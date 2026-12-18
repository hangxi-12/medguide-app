#!/usr/bin/env python3
"""给 15 条人工整理常见药写入“大白话简表”字段。

quick-dose.js 会优先读取这些字段，避免长段说明书里出现“儿童/首剂/必要时”
等词时把整条药品的用量都退化成“请按说明书”。
字段全部来自 data/drugs.json 里已人工核对的 how_to_take_label / timing_label。
"""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"

QUICK = {
    "DRUG101": {
        "quick_dose_label": "成人一次用多少",
        "quick_dose_value": "100mg",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天1次",
        "quick_timing": "饭前至少30分钟空腹，整片吞服，不要掰开或嚼碎；急救时的首剂嚼服必须听医生安排。",
    },
    "DRUG102": {
        "quick_dose_label": "成人一次几粒",
        "quick_dose_value": "1粒",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天2次（早晚各一次）",
        "quick_timing": "最好在餐中或餐后服用；整粒吞服，不能打开、溶解或嚼碎。",
    },
    "DRUG103": {
        "quick_dose_label": "成人一次几片",
        "quick_dose_value": "1片（0.5g）",
        "quick_frequency_label": "24小时最多几次",
        "quick_frequency_value": "不超过4次（间隔4—6小时）",
        "quick_timing": "说明书未限定饭前饭后，随餐或餐后服可减少胃部不适；6—12岁儿童一次半片，用药前先问医生或药师。",
    },
    "DRUG104": {
        "quick_dose_label": "成人一次几片",
        "quick_dose_value": "1片（10mg）",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天1次",
        "quick_timing": "每天固定时间服用，饭前饭后均可；12岁以下儿童按体重分剂量，先问医生或药师。",
    },
    "DRUG105": {
        "quick_dose_label": "成人一次几袋",
        "quick_dose_value": "1袋（3g）",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天3次",
        "quick_timing": "1袋用约50ml温水混匀后快速服完；急性腹泻首次可加倍。腹泻时两餐之间服，胃炎、结肠炎饭前服，胃食管反流饭后服。",
    },
    "DRUG106": {
        "quick_dose_label": "开始怎么喝",
        "quick_dose_value": "按每公斤体重50ml",
        "quick_frequency_label": "多久喝完",
        "quick_frequency_value": "4—6小时内服完",
        "quick_timing": "1袋5.125g用250ml温开水溶解，少量多次喝；之后按脱水情况调整到腹泻停止。不能直接吃粉末，也别用牛奶、果汁冲。",
    },
    "DRUG107": {
        "quick_dose_label": "成人一次几片",
        "quick_dose_value": "1—2片（溃疡时2片）",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天3—4次（溃疡时4次）",
        "quick_timing": "必须嚼碎后服用；饭后1—2小时、睡前或胃部不适时嚼服。",
    },
    "DRUG108": {
        "quick_dose_label": "一次用多少",
        "quick_dose_value": "20mg",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天1次",
        "quick_timing": "晨起空腹，餐前约30分钟；整粒吞服，不可咀嚼或压碎。疗程听医生的。",
    },
    "DRUG109": {
        "quick_dose_label": "成人一次几片",
        "quick_dose_value": "1片",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天2次",
        "quick_timing": "饭后服用；服药期间不得饮酒或喝含酒精饮料。",
    },
    "DRUG110": {
        "quick_dose_label": "成人一次喝多少",
        "quick_dose_value": "10ml",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天2次",
        "quick_timing": "最好随餐服用；12岁以下儿童按年龄减量，具体问医生或药师。",
    },
    "DRUG111": {
        "quick_dose_label": "一次涂多少",
        "quick_dose_value": "按痛处取适量（约3—5厘米或更多）",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天3—4次",
        "quick_timing": "外用，轻轻揉搓到药物渗入皮肤；避免长期大面积使用。",
    },
    "DRUG112": {
        "quick_dose_label": "一次涂多少",
        "quick_dose_value": "摇匀后取适量涂患处",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天2—3次",
        "quick_timing": "局部外用；涂前先清洁皮肤。",
    },
    "DRUG113": {
        "quick_dose_label": "一次涂多少",
        "quick_dose_value": "取适量涂患处",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天2次",
        "quick_timing": "局部外用；先清洁患处再涂。",
    },
    "DRUG114": {
        "quick_dose_label": "一次几滴",
        "quick_dose_value": "1滴",
        "quick_frequency_label": "一天几次",
        "quick_frequency_value": "一天3次（需要时可增加）",
        "quick_timing": "滴眼；与其他滴眼液间隔30分钟，眼膏在本品之后用；每天超过10次先问眼科医生。",
    },
    "DRUG115": {
        "quick_dose_label": "起始用量",
        "quick_dose_value": "每日30ml",
        "quick_frequency_label": "维持用量",
        "quick_frequency_value": "每日10—25ml",
        "quick_timing": "宜在早餐时一次服用；治疗几天后可根据情况酌减。",
    },
}


def apply(path, compact=False):
    payload = json.loads(path.read_text(encoding="utf-8"))
    records = payload.get("records", [])
    hit = 0
    for record in records:
        patch = QUICK.get(record.get("drug_id"))
        if not patch:
            continue
        record.update(patch)
        hit += 1
    if compact:
        text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    else:
        text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    path.write_text(text, encoding="utf-8")
    return hit


def main():
    a = apply(DATA / "curated-details.json", compact=True)
    b = apply(DATA / "drugs.json")
    print(f"curated-details {a} 条，drugs.json {b} 条已补 quick_* 字段")


if __name__ == "__main__":
    main()