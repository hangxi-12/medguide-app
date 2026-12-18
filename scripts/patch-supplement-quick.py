#!/usr/bin/env python3
"""给需要分人群/分年龄用量的保健食品补“大白话简表”字段。

字段逐字来自 data/supplements.json 里的 usage（公开保健食品标签）。
quick-dose.js 优先读取这些字段，避免一句多人群用法只能显示“请按说明书”。
"""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PATH = ROOT / "data" / "supplements.json"

QUICK = {
    "卫食健字(1997)第723号": {
        "quick_dose_label": "一般成人一次",
        "quick_dose_value": "1粒胶囊＋1支口服液",
        "quick_frequency_label": "60岁以上一次",
        "quick_frequency_value": "2粒胶囊（具体按标签）",
        "quick_timing": "每日1次；具体用量以手中包装标签为准。",
    },
    "食健备G201844000382": {
        "quick_dose_label": "4-17岁一次",
        "quick_dose_value": "每日1次，每次1片",
        "quick_frequency_label": "成人/孕妇/乳母",
        "quick_frequency_value": "每日1次，每次1-2片",
        "quick_timing": "咀嚼食用。",
    },
    "国食健注G20110396": {
        "quick_dose_label": "一次几粒",
        "quick_dose_value": "1粒",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天1次",
        "quick_timing": "随餐食用。",
    },
    "食健备G202444001747": {
        "quick_dose_label": "4-13岁一次",
        "quick_dose_value": "每日1次，每次1支",
        "quick_frequency_label": "14岁以上一次",
        "quick_frequency_value": "每日1次，每次1-2支",
        "quick_timing": "按年龄选择用量，具体以包装标签为准。",
    },
    "国食健字G20040219": {
        "quick_dose_label": "一次各几片",
        "quick_dose_value": "各1片",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天2次",
        "quick_timing": "以水送服。",
    },
    "食健备G202044000802": {
        "quick_dose_label": "一次几片",
        "quick_dose_value": "1～3片",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天1次",
        "quick_timing": "咀嚼或吞服；按标签用量，不要超量。",
    },
    "食健备G201744000194": {
        "quick_dose_label": "一次几片",
        "quick_dose_value": "2片",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天2次",
        "quick_timing": "吞服；不宜超过推荐量。",
    },
    "食健备G202144100644": {
        "quick_dose_label": "一次几片",
        "quick_dose_value": "1片",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天1次",
        "quick_timing": "睡前30分钟，咀嚼食用或吞服。",
    },
    "国食健注G20150889": {
        "quick_dose_label": "一次几片",
        "quick_dose_value": "1片",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天1次",
        "quick_timing": "睡前30分钟服用；不要白天吃。",
    },
}


def main():
    payload = json.loads(PATH.read_text(encoding="utf-8"))
    hit = 0
    for record in payload.get("records", []):
        patch = QUICK.get(record.get("approval_number"))
        if patch:
            record.update(patch)
            hit += 1
    PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"已补快捷简表字段 {hit} 条")


if __name__ == "__main__":
    main()