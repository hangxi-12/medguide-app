# -*- coding: utf-8 -*-
"""用本地 GPT-SoVITS 9880 服务，把药库里的药品生成大肥鱼音色的播报音频。

用法：
    python scripts/tts-dafeiyu.py            # 全部缺音频的记录
    python scripts/tts-dafeiyu.py DRUG101    # 只做指定记录
"""
import gzip
import json
import pathlib
import subprocess
import sys
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "drugs.json"
OUT_DIR = ROOT / "audio" / "drugs"
API = "http://127.0.0.1:9880/tts"
REF = "D:/GPT-SoVITS/ref/dafeiyu_ref8s.wav"
FFMPEG = r"D:\软件\实用工具\AI\tools\bin\ffmpeg.exe"


def build_text(r):
    name = str(r.get("drug_name") or "").strip()
    brand = str(r.get("brand_names") or "").strip()
    strength = str(r.get("strength") or "").strip()
    form = str(r.get("dosage_form") or "").strip()
    head = name + (f"，{brand}" if brand else "")
    head += "，" + "，".join(x for x in (strength, form) if x) if (strength or form) else ""
    parts = [
        f"嗨，我是大肥鱼。今天想跟你说说{head}。",
        f"它是用来干嘛的呢：{str(r.get('indications_plain') or '').strip()}",
        f"怎么吃：{str(r.get('how_to_take_label') or '').strip()}",
        f"什么时候吃比较好：{str(r.get('timing_label') or '').strip()}",
        "吃药这事呀，别着急，按说明书或者医生的安排来就好。",
        f"这些情况要当心：{str(r.get('contraindications_label') or '').strip()}",
        f"出现这些情况要马上就医：{str(r.get('red_flags') or '').strip()}",
        "最后唠叨一句：按时吃药，多喝温水，好好休息，早点好起来呀。我是大肥鱼，下次见。",
    ]
    return "\n".join(p for p in parts if p and not p.endswith("："))


def synth(text, out_wav):
    body = json.dumps(
        {
            "text": text,
            "text_lang": "all_zh",
            "ref_audio_path": REF,
            "prompt_text": "",
            "prompt_lang": "all_zh",
            "top_k": 15,
            "top_p": 1,
            "temperature": 1,
            "text_split_method": "cut5",
            "batch_size": 1,
            "speed_factor": 1.0,
            "streaming_mode": False,
            "media_type": "wav",
            "repetition_penalty": 1.35,
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(API, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=1800) as resp:
        audio = resp.read()
    if len(audio) < 1000:
        raise RuntimeError(audio[:300].decode("utf-8", "ignore"))
    out_wav.write_bytes(audio)


def to_mp3(wav, mp3):
    subprocess.run(
        [FFMPEG, "-y", "-i", str(wav), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
         "-ac", "1", "-ar", "32000", "-b:a", "64k", str(mp3), "-loglevel", "error"],
        check=True,
    )


def sync_speech_fields():
    """把 drugs.json 的 speech_audio 同步到索引、curated-details 和 gzip 索引。"""
    data_dir = ROOT / "data"
    source = json.loads((data_dir / "drugs.json").read_text(encoding="utf-8"))
    speech_map = {
        rec["drug_id"]: rec["speech_audio"]
        for rec in source.get("records", [])
        if rec.get("drug_id") and rec.get("speech_audio")
    }
    if not speech_map:
        return
    index_payload = json.loads(
        (data_dir / "drugs-index.json").read_text(encoding="utf-8")
    )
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
    only = set(sys.argv[1:])
    payload = json.loads(DATA.read_text(encoding="utf-8"))
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    changed = False
    for rec in payload.get("records", []):
        rid = rec.get("drug_id")
        if only and rid not in only:
            continue
        mp3 = OUT_DIR / f"{rid}.mp3"
        if mp3.exists() and not only:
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


if __name__ == "__main__":
    main()