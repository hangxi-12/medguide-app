# -*- coding: utf-8 -*-
"""用本地 GPT-SoVITS 9880 服务，按小鲸鱼机器人同款音色参数生成大肥鱼播报音频。

关键点（对齐机器人项目 src/dafeiyu_bot/tts.py）：
- 参考音：D:\\voice-src\\ref_dafeiyu.wav（9.10s 主参考音）
- 参考文本必须与参考音逐字对应；留空会走 prompt-free 模式，声音发闷、像“卡痰”的机器。
- 音色稳定性参数：temperature 0.85 / top_k 10 / top_p 0.9。
- 合成后做 3 点平滑去毛刺 + 峰值归一到 -1dBFS，再转 96k 单声道 mp3。

用法：
    python scripts/tts-dafeiyu.py                  # 补缺失（15 条常见药 + 3 条首页常用保健食品）
    python scripts/tts-dafeiyu.py --force DRUG101  # 重做指定记录
    python scripts/tts-dafeiyu.py --force SUP201 SUP236 SUP258
"""
import array
import gzip
import io
import json
import pathlib
import re
import subprocess
import sys
import time
import urllib.request
import wave

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "drugs.json"
DATA_SUPP = ROOT / "data" / "supplements.json"
OUT_DIR = ROOT / "audio" / "drugs"
OUT_SUPP = ROOT / "audio" / "supplements"
API = "http://127.0.0.1:9880/tts"
REF = r"D:\voice-src\ref_dafeiyu.wav"
PROMPT_TEXT = "谁是吃白饭的大肥鱼呀我刚才明明在认真思考只是肚子有一点点饿嘛"
FFMPEG = r"D:\软件\实用工具\AI\tools\bin\ffmpeg.exe"
SUPPLEMENT_IDS_DEFAULT = ["SUP201", "SUP236", "SUP258"]
TARGET_PEAK = int(32767 * 0.89)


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


def polish_audio(wav_bytes):
    """与机器人 tts.py 相同的 3 点平滑 + 峰值归一，保留音色与高频。"""
    with wave.open(io.BytesIO(wav_bytes), "rb") as src:
        nch, sw, fr, n = src.getnchannels(), src.getsampwidth(), src.getframerate(), src.getnframes()
        raw = src.readframes(n)
    if sw != 2 or not raw or n / float(fr) < 0.45:
        raise RuntimeError("TTS 返回的音频为空或过短")
    samples = array.array("h")
    samples.frombytes(raw)
    if max((abs(v) for v in samples), default=0) == 0:
        raise RuntimeError("TTS 返回全静音")
    out = array.array("h", samples)
    for i in range(1, len(samples) - 1):
        out[i] = int(0.25 * samples[i - 1] + 0.5 * samples[i] + 0.25 * samples[i + 1])
    peak = max((abs(v) for v in out), default=0)
    if peak > 0 and peak < TARGET_PEAK:
        gain = TARGET_PEAK / peak
        out = array.array("h", (max(-32768, min(32767, int(v * gain))) for v in out))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as dst:
        dst.setnchannels(nch)
        dst.setsampwidth(sw)
        dst.setframerate(fr)
        dst.writeframes(out.tobytes())
    return buf.getvalue()


def synth(text, out_wav):
    body = json.dumps(
        {
            "text": text,
            "text_lang": "all_zh",
            "ref_audio_path": REF,
            "prompt_text": PROMPT_TEXT,
            "prompt_lang": "all_zh",
            "top_k": 10,
            "top_p": 0.9,
            "temperature": 0.85,
            "text_split_method": "cut5",
            "batch_size": 1,
            "speed_factor": 1.0,
            "streaming_mode": False,
            "media_type": "wav",
            "repetition_penalty": 1.35,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(API, data=body, headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=1800) as resp:
                audio = resp.read()
            if len(audio) < 1000:
                raise RuntimeError("音频过短")
            polished = polish_audio(audio)
            out_wav.write_bytes(polished)
            return
        except Exception as exc:  # noqa: BLE001
            last = exc
            print(f"  第 {attempt + 1} 次合成失败：{exc}", flush=True)
            time.sleep(1)
    raise RuntimeError(f"TTS 合成失败：{last}")


def to_mp3(wav, mp3):
    subprocess.run(
        [
            FFMPEG, "-y", "-i", str(wav), "-ac", "1", "-ar", "32000",
            "-c:a", "libmp3lame", "-b:a", "96k", str(mp3), "-loglevel", "error",
        ],
        check=True,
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
        wav = OUT_DIR / f"{rid}.wav"
        synth(text, wav)
        to_mp3(wav, mp3)
        wav.unlink(missing_ok=True)
        rec["speech_audio"] = f"audio/drugs/{rid}.mp3"
        changed = True
        print(f"[{rid}] ok {mp3.stat().st_size // 1024} KB", flush=True)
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
        wav = OUT_SUPP / f"{sid}.wav"
        synth(text, wav)
        to_mp3(wav, mp3)
        wav.unlink(missing_ok=True)
        rec["speech_audio"] = f"audio/supplements/{sid}.mp3"
        supp_changed = True
        print(f"[{sid}] ok {mp3.stat().st_size // 1024} KB", flush=True)
    if supp_changed:
        DATA_SUPP.write_text(json.dumps(supp_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("supplements.json 已更新 speech_audio", flush=True)


if __name__ == "__main__":
    main()