# -*- coding: utf-8 -*-
"""用 BreezeBlue 原版「大肥鱼（迷糊版）」音色生成用药说明播报音频。

关键点：
- 音色是 BreezeBlue 音色库里的「大肥鱼（迷糊版）」，Voice ID：voc_8yud7hz7c9q2。
- 这与 D:\\软件\\大肥鱼（迷糊版）.wav 试听音频是同一云端音色，不经过本地 GPT-SoVITS 克隆。
- 模型：breeze-tts-2（Breeze TTS 2），语言：zh，输出：24kHz 单声道 128kbps MP3。
- 需要环境变量 BRZ_API_KEY（或 BREEZE_API_KEY）；密钥只在本机环境变量里使用，不要写进仓库。
- 计费：账户积分，中文每字 2 计费单位、10 单位 = 1 credit；18 条文本合计约 1275 credits。

用法：
    $env:BRZ_API_KEY = "brz_..."
    python scripts/tts-dafeiyu.py                  # 补缺失（15 条常见药 + 3 条首页常用保健食品）
    python scripts/tts-dafeiyu.py --force DRUG101  # 重做指定记录
    python scripts/tts-dafeiyu.py --force SUP201 SUP236 SUP258
"""
import gzip
import json
import os
import pathlib
import re
import sys
import time
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "drugs.json"
DATA_SUPP = ROOT / "data" / "supplements.json"
OUT_DIR = ROOT / "audio" / "drugs"
OUT_SUPP = ROOT / "audio" / "supplements"
API_BASE = "https://api.breeze.blue/v1"
VOICE_ID = "voc_8yud7hz7c9q2"
MODEL_ID = "breeze-tts-2"
OUTPUT_FORMAT = "mp3_24000_128"
SUPPLEMENT_IDS_DEFAULT = ["SUP201", "SUP236", "SUP258"]


def normalize_speech(value):
    """把说明书字段整理成适合朗读的文本；只改单位/符号写法，不改数字与条件。"""
    text = str(value or "").strip()
    text = text.replace("®", "").replace("™", "")
    text = text.replace("（Ⅲ）", "三型").replace("(Ⅲ)", "三型")
    text = text.replace("（Ⅱ）", "二型").replace("(Ⅱ)", "二型")
    text = text.replace("（Ⅰ）", "一型").replace("(Ⅰ)", "一型")
    text = text.replace("Ⅳ", "四").replace("Ⅲ", "三").replace("Ⅱ", "二").replace("Ⅰ", "一")
    text = re.sub(r"(\d+(?:\.\d+)?)\s*mg\s*/\s*ml", r"\1毫克每毫升", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*μg\s*/\s*ml", r"\1微克每毫升", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*ml\s*/\s*min", r"\1毫升每分钟", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*ml\s*/\s*kg", r"\1毫升每公斤", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*mg", r"\1毫克", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*μg", r"\1微克", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*ml", r"\1毫升", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*kg", r"\1公斤", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*g(?![a-zA-Z])", r"\1克", text, flags=re.I)
    text = re.sub(r"(\d+(?:\.\d+)?)\s*min", r"\1分钟", text, flags=re.I)
    text = text.replace("毫升/kg", "毫升每公斤").replace("/kg", "每公斤")
    text = text.replace("Yep", "").replace("℃", "摄氏度").replace("×", "乘")
    text = re.sub(r"(\d+(?:\.\d+)?)\s*[—\-−~～至]\s*(\d+(?:\.\d+)?)", r"\1到\2", text)
    text = text.replace("~", "到").replace("～", "到")
    text = re.sub(r"(毫克|毫升|微克|克|升)/(公斤|千克|毫升|升)", r"\1每\2", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()


def build_text(r):
    name = normalize_speech(r.get("drug_name"))
    parts = [
        f"嗨，我是大肥鱼。今天想跟你说说{name}。",
        f"它是用来干嘛的呢：{normalize_speech(r.get('indications_plain'))}",
        f"怎么吃：{normalize_speech(r.get('how_to_take_label'))}",
        f"什么时候吃比较好：{normalize_speech(r.get('timing_label'))}",
        f"这些情况要特别注意：{normalize_speech(r.get('contraindications_label'))}另外，{normalize_speech(r.get('cautions_label'))}",
        f"出现下面这些情况，要马上就医：{normalize_speech(r.get('red_flags'))}",
        f"要是忘记吃了：{normalize_speech(r.get('missed_dose_label'))}",
        "最后唠叨一句：按时吃药，多喝温水，好好休息，早点好起来呀。我是大肥鱼，下次见。",
    ]
    return "\n".join(p for p in parts if p and not p.endswith("："))


def build_supplement_text(r):
    name = normalize_speech(r.get("product_name"))
    parts = [
        f"嗨，我是大肥鱼。今天想跟你说说{name}。",
        "先提醒一句：保健食品不是药，不能代替药物治疗疾病。",
        f"它的保健功能是：{normalize_speech(r.get('health_function'))}",
        f"适合哪些人：{normalize_speech(r.get('suitable'))}",
        f"哪些人不适合：{normalize_speech(r.get('unsuitable'))}",
        f"怎么吃：{normalize_speech(r.get('usage'))}",
        f"要注意：{normalize_speech(r.get('cautions'))}",
        "最后唠叨一句：保健食品按标签吃就好，身体不舒服，记得找医生或药师。我是大肥鱼，下次见。",
    ]
    return "\n".join(p for p in parts if p and not p.endswith("："))


def _api_key():
    key = os.environ.get("BRZ_API_KEY") or os.environ.get("BREEZE_API_KEY") or ""
    key = key.strip()
    if not key:
        raise RuntimeError("缺少环境变量 BRZ_API_KEY（或 BREEZE_API_KEY）")
    return key


def _find_ready_history(text, key):
    """查找同一音色、同一文本的已完成历史，避免网络中断后重复扣费。"""
    req = urllib.request.Request(
        f"{API_BASE}/history?limit=20",
        headers={"xi-api-key": key},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    for item in data.get("history", []):
        if (
            item.get("voice_id") == VOICE_ID
            and item.get("text") == text
            and item.get("state") == "ready"
            and item.get("history_item_id")
        ):
            return item["history_item_id"]
    return None


def _download_history(history_id, key, out_mp3):
    req = urllib.request.Request(
        f"{API_BASE}/history/{history_id}/audio",
        headers={"xi-api-key": key},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        audio = resp.read()
        ctype = resp.headers.get("content-type", "")
    _save_mp3(audio, ctype, out_mp3)
    print(f"  recovered history {history_id} -> {out_mp3.name}: {len(audio) // 1024} KB", flush=True)


def _save_mp3(audio, ctype, out_mp3):
    if len(audio) < 4000:
        raise RuntimeError(f"BreezeBlue 返回音频过短：{len(audio)} bytes，content-type={ctype}")
    if not (audio[:3] == b"ID3" or (audio[0] == 0xFF and (audio[1] & 0xE0) == 0xE0)):
        raise RuntimeError(f"BreezeBlue 返回的不是 MP3：content-type={ctype}，头部={audio[:16]!r}")
    tmp = out_mp3.with_suffix(".mp3.tmp")
    tmp.write_bytes(audio)
    os.replace(tmp, out_mp3)


def synth(text, out_mp3):
    """调用 BreezeBlue 同步 TTS，返回 MP3 字节并写入 out_mp3（先写临时文件，成功后替换）。"""
    key = _api_key()
    # 同音色同文本的已完成生成直接复用，防止超时/重跑重复扣积分
    try:
        reused = _find_ready_history(text, key)
    except Exception:  # noqa: BLE001
        reused = None
    if reused:
        _download_history(reused, key, out_mp3)
        return
    url = f"{API_BASE}/text-to-speech/{VOICE_ID}?output_format={OUTPUT_FORMAT}"
    payload = {
        "text": text,
        "model_id": MODEL_ID,
        "language_code": "zh",
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "xi-api-key": key,
        },
        method="POST",
    )
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            audio = resp.read()
            ctype = resp.headers.get("content-type", "")
    except Exception as exc:  # noqa: BLE001
        # 不立刻重发 POST：先等后台生成落盘，再从历史记录下载，避免重复扣积分
        for _ in range(12):
            time.sleep(5)
            try:
                hid = _find_ready_history(text, key)
                if hid:
                    _download_history(hid, key, out_mp3)
                    return
            except Exception:  # noqa: BLE001
                pass
        raise RuntimeError(f"BreezeBlue 请求失败且历史记录未找到：{exc}") from exc
    _save_mp3(audio, ctype, out_mp3)
    print(
        f"  ok {out_mp3.name}: {len(audio) // 1024} KB, {time.time() - started:.1f}s",
        flush=True,
    )


def sync_speech_fields():
    data_dir = ROOT / "data"
    source = json.loads((data_dir / "drugs.json").read_text(encoding="utf-8"))
    speech_map = {
        rec["drug_id"]: rec["speech_audio"]
        for rec in source.get("records", [])
        if rec.get("drug_id") and rec.get("speech_audio")
    }
    if not speech_map:
        return
    index_payload = json.loads((data_dir / "drugs-index.json").read_text(encoding="utf-8"))
    for rec in index_payload.get("records", []):
        audio = speech_map.get(rec.get("drug_id"))
        if audio:
            rec["speech_audio"] = audio
    (data_dir / "drugs-index.json").write_text(
        json.dumps(index_payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    (data_dir / "drugs-index.json.gz").write_bytes(
        gzip.compress((data_dir / "drugs-index.json").read_bytes(), 6)
    )
    curated_path = data_dir / "curated-details.json"
    curated_payload = json.loads(curated_path.read_text(encoding="utf-8"))
    for rec in curated_payload.get("records", []):
        audio = speech_map.get(rec.get("drug_id"))
        if audio:
            rec["speech_audio"] = audio
    curated_path.write_text(
        json.dumps(curated_payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    print("索引与 curated-details 已同步 speech_audio", flush=True)


def main():
    args = sys.argv[1:]
    force = "--force" in args
    only = {a for a in args if not a.startswith("--")}
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    OUT_SUPP.mkdir(parents=True, exist_ok=True)

    payload = json.loads(DATA.read_text(encoding="utf-8"))
    changed = False
    for rec in payload.get("records", []):
        rid = rec.get("drug_id")
        if only and rid not in only:
            continue
        mp3 = OUT_DIR / f"{rid}.mp3"
        if mp3.exists() and not force and not only:
            rec["speech_audio"] = f"audio/drugs/{rid}.mp3"
            changed = True
            continue
        text = build_text(rec)
        print(f"[{rid}] {rec.get('drug_name')} -> {len(text)} 字", flush=True)
        synth(text, mp3)
        rec["speech_audio"] = f"audio/drugs/{rid}.mp3"
        changed = True
    if changed:
        DATA.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("drugs.json 已更新 speech_audio", flush=True)
        sync_speech_fields()

    supp_payload = json.loads(DATA_SUPP.read_text(encoding="utf-8"))
    supp_changed = False
    for rec in supp_payload.get("records", []):
        sid = rec.get("supplement_id")
        if only:
            if sid not in only:
                continue
        elif sid not in SUPPLEMENT_IDS_DEFAULT:
            continue
        mp3 = OUT_SUPP / f"{sid}.mp3"
        if mp3.exists() and not force and not only:
            rec["speech_audio"] = f"audio/supplements/{sid}.mp3"
            supp_changed = True
            continue
        text = build_supplement_text(rec)
        print(f"[{sid}] {rec.get('product_name')} -> {len(text)} 字", flush=True)
        synth(text, mp3)
        rec["speech_audio"] = f"audio/supplements/{sid}.mp3"
        supp_changed = True
    if supp_changed:
        DATA_SUPP.write_text(json.dumps(supp_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("supplements.json 已更新 speech_audio", flush=True)


if __name__ == "__main__":
    main()