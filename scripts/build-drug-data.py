import argparse
import gzip
import hashlib
import json
import re
from pathlib import Path

from pypinyin import lazy_pinyin

BASE = Path(__file__).resolve().parent.parent
ROOT = Path(r"D:\tmp-cpm-ddi-kg")
OUT = BASE / "data"
CURATED = OUT / "drugs.json"
TODAY = "2026-12-06"
SOURCE_URL = "https://github.com/jdjzq/CPM-DDI-KG"
SOURCE_NAME = "CPM-DDI-KG 公开说明书数据集"
SOURCE_VERSION = "v1.0 · 说明书字段摘录"

CATEGORY_DEFS = [
    {"id": "pain", "name": "退烧止痛", "icon": "thermometer",
     "words": ["发热", "退热", "解热", "镇痛", "疼痛", "头痛", "牙痛", "痛经", "关节痛", "肌肉痛", "神经痛"]},
    {"id": "cold", "name": "感冒咳嗽", "icon": "wind",
     "words": ["感冒", "流感", "咳嗽", "咳痰", "鼻塞", "流涕", "打喷嚏", "咽痛", "咽喉肿痛"]},
    {"id": "gut", "name": "肠胃消化", "icon": "stomach",
     "words": ["胃酸", "反酸", "胃痛", "胃胀", "消化不良", "腹泻", "便秘", "恶心", "呕吐", "肠道", "腹胀", "食欲不振"]},
    {"id": "allergy", "name": "过敏皮肤", "icon": "flower",
     "words": ["过敏", "荨麻疹", "瘙痒", "皮炎", "湿疹", "抗组胺"]},
    {"id": "eye_ear", "name": "眼耳鼻", "icon": "eye",
     "words": ["结膜炎", "角膜炎", "干眼", "眼疲劳", "鼻炎", "鼻窦炎", "中耳炎", "耳道", "滴眼", "滴耳", "滴鼻"]},
    {"id": "infection", "name": "抗感染", "icon": "shield",
     "words": ["感染", "细菌", "抗菌", "抗生素", "真菌", "病毒"]},
    {"id": "chronic", "name": "慢病管理", "icon": "clock",
     "words": ["高血压", "糖尿病", "高血糖", "高血脂", "冠心病", "心绞痛", "心律失常", "心力衰竭", "脑梗"]},
    {"id": "women_child", "name": "妇儿用药", "icon": "user",
     "words": ["妇科", "月经", "阴道", "痛经", "儿童", "小儿", "婴幼儿", "儿科"]},
    {"id": "nutrition", "name": "维生素营养", "icon": "flower",
     "words": ["维生素", "补钙", "缺钙", "缺铁", "补铁", "补锌", "叶酸", "营养不良"]},
    {"id": "external", "name": "外用止痛", "icon": "pill",
     "words": ["外用", "跌打", "扭伤", "止痛膏", "贴膏", "搽剂", "气雾剂"]},
]


FORM_WORDS = [
    ("肠溶胶囊", "肠溶胶囊"), ("肠溶片", "肠溶片"), ("缓释胶囊", "缓释胶囊"),
    ("缓释片", "缓释片"), ("控释片", "控释片"), ("分散片", "分散片"),
    ("咀嚼片", "咀嚼片"), ("泡腾片", "泡腾片"), ("口腔崩解片", "口腔崩解片"),
    ("软胶囊", "软胶囊"), ("胶囊", "胶囊"), ("胶丸", "胶丸"),
    ("颗粒", "颗粒"), ("口服溶液", "口服溶液"), ("口服液", "口服液"),
    ("糖浆", "糖浆"), ("混悬液", "混悬液"), ("滴剂", "滴剂"),
    ("喷雾剂", "喷雾剂"), ("气雾剂", "气雾剂"), ("软膏", "软膏"),
    ("乳膏", "乳膏"), ("凝胶", "凝胶"), ("洗剂", "洗剂"),
    ("栓", "栓剂"), ("丸", "丸剂"), ("散", "散剂"), ("贴", "贴剂"),
    ("滴眼液", "滴眼液"), ("滴耳液", "滴耳液"), ("滴鼻液", "滴鼻液"),
    ("注射液", "注射液"), ("注射剂", "注射剂"), ("片", "片剂"),
]


def clean(value, limit=1200):
    text = str(value or "").replace("\u3000", " ").replace("\xa0", " ")
    text = re.sub(r"\s+", " ", text).strip()
    if not text:
        return ""
    if len(text) <= limit:
        return text
    cut = text[:limit]
    pos = max(cut.rfind("。"), cut.rfind("；"), cut.rfind(";"), cut.rfind("，"))
    if pos >= limit * 0.6:
        cut = cut[:pos + 1]
    return cut.rstrip("，；;。 ") + "……"


def infer_form(name, given):
    given = clean(given, 30)
    aliases = {
        "胶囊药": "胶囊",
        "片剂": "片剂",
        "丸剂": "丸剂",
        "颗粒剂": "颗粒剂",
        "散剂": "散剂",
        "软膏剂": "软膏",
        "糖浆剂": "糖浆",
        "滴眼剂": "滴眼液",
        "眼膏剂": "眼膏",
        "混悬液剂": "混悬液",
        "粉剂": "粉剂",
    }
    if given in aliases:
        return aliases[given]
    if given and given not in ("其他", "其它", "未知"):
        return given
    for word, label in FORM_WORDS:
        if word in name:
            return label
    return given or "未注明"


def approval_type(no):
    no = clean(no, 60)
    if no.startswith("国药准字"):
        return "国药准字"
    return "其他"


def otc_label(ins, rule):
    raw = clean(ins.get("indicationType", ""), 50)
    if "OTC" in raw.upper():
        return "OTC"
    if str(rule.get("otc", "")) == "1":
        return "OTC"
    return "处方药"


def timing_from_dosage(dosage):
    text = clean(dosage, 1200)
    if not text:
        return "说明书未单列服用时间；请按说明书或医嘱，固定时间服用。"
    for sentence in re.split(r"[。；;]", text):
        if re.search(r"饭前|饭后|空腹|睡前|晨服|随餐|餐前|餐后", sentence):
            return clean(sentence, 200) + "。"
    return "说明书未单列服用时间；请按说明书或医嘱，固定时间服用。"


def drug_id(approval, name, spec):
    raw = f"{approval}|{name}|{spec}".encode("utf-8")
    return "DRUG" + hashlib.sha1(raw).hexdigest()[:10].upper()


def shard_for(did):
    return hashlib.sha1(did.encode("utf-8")).hexdigest()[:2]


def pinyin_fields(*values):
    text = " ".join(clean(v, 200) for v in values if clean(v, 200))
    if not text:
        return "", ""
    pieces = lazy_pinyin(text, errors="ignore")
    cleaned = [re.sub(r"[^a-z0-9]", "", p.lower()) for p in pieces]
    cleaned = [p for p in cleaned if p]
    return "".join(cleaned), "".join(p[0] for p in cleaned)


def categories_for(name, indications, form):
    haystack = " ".join([clean(name, 160), clean(indications, 1200), clean(form, 40)])
    matched = []
    for item in CATEGORY_DEFS:
        if any(word in haystack for word in item["words"]):
            matched.append(item["id"])
        if len(matched) >= 3:
            break
    return matched


def index_item(record):
    name = clean(record.get("drug_name"), 120)
    brands = clean(record.get("brand_names"), 200)
    pinyin, initials = pinyin_fields(name)
    brand_pinyin, brand_initials = pinyin_fields(brands)
    item = {
        "drug_id": record.get("drug_id", ""),
        "drug_name": name,
        "brand_names": brands,
        "active_ingredient": record.get("active_ingredient", ""),
        "dosage_form": record.get("dosage_form", ""),
        "strength": record.get("strength", ""),
        "manufacturer": record.get("manufacturer", ""),
        "approval_number": record.get("approval_number", ""),
        "otc_status": record.get("otc_status", ""),
        "product_type": record.get("product_type", "drug"),
        "approval_number_type": record.get("approval_number_type", "国药准字"),
        "detail_shard": record.get("detail_shard", ""),
        "status": record.get("status", "approved"),
        "demo": bool(record.get("demo", False)),
        "pinyin": pinyin,
        "pinyin_initials": initials,
        "brand_pinyin": brand_pinyin,
        "brand_initials": brand_initials,
        "categories": categories_for(
            name,
            record.get("indications_plain", ""),
            record.get("dosage_form", ""),
        ),
    }
    return item



def base_record():
    return {
        "image_front": "",
        "image_source": "",
        "status": "approved",
        "demo": False,
        "product_type": "drug",
        "approval_number_type": "国药准字",
        "reviewed_by": "公开说明书数据整理",
        "review_date": TODAY,
        "review_level": "public_dataset",
    }


def build_dataset_record(ins, rule, outer_name):
    name = clean(ins.get("medicineName") or ins.get("genericName") or outer_name, 120)
    approval = clean(ins.get("approvalNo"), 60)
    spec = clean(ins.get("specification"), 100)
    if not name or not approval.startswith("国药准字"):
        return None
    did = drug_id(approval, name, spec)
    pregnancy = clean(ins.get("pregnancyAndLactation"), 400)
    pediatric = clean(ins.get("pediatricUse"), 300)
    geriatric = clean(ins.get("geriatricUse"), 300)
    cautions = [clean(ins.get("warning"), 800)]
    for item in (pregnancy, pediatric, geriatric):
        if item and item not in ("尚不明确", "尚不明确。", "未进行该项研究且暂无可靠文献参考。"):
            cautions.append(item)
    cautions_text = " ".join([x for x in cautions if x])
    record = base_record()
    brands = rule.get("brandList") or []
    brand_text = "、".join([clean(x, 30) for x in brands[:10] if clean(x, 30)])
    record.update({
        "drug_id": did,
        "drug_name": name,
        "brand_names": brand_text,
        "active_ingredient": clean(ins.get("ingredients"), 500),
        "dosage_form": infer_form(name, rule.get("medicineDosageForm")),
        "strength": spec or "规格未注明",
        "manufacturer": clean(ins.get("manufacturer"), 120),
        "approval_number": approval,
        "otc_status": otc_label(ins, rule),
        "indications_plain": clean(ins.get("indications"), 900),
        "how_to_take_label": clean(ins.get("dosage"), 1200),
        "timing_label": timing_from_dosage(ins.get("dosage")),
        "missed_dose_label": "说明书未写明漏服处理；如漏服，请咨询医生或药师，不要下次吃双倍剂量。",
        "contraindications_label": clean(ins.get("contraindications"), 900),
        "cautions_label": clean(cautions_text, 1200),
        "interactions_label": clean(ins.get("interactionsOfDrugs"), 900),
        "elderly_note": geriatric,
        "storage": clean(ins.get("storage"), 150),
        "red_flags": "如出现呼吸困难、面部或喉咙肿胀、意识不清、严重皮疹、持续呕吐或便血，立即就医。",
        "source_url": SOURCE_URL,
        "source_name": SOURCE_NAME,
        "source_version": SOURCE_VERSION,
        "label_revision_date": clean(ins.get("modifyDate"), 40),
        "adverse_reactions_label": clean(ins.get("adverseReactions"), 700),
        "detail_shard": shard_for(did),
    })
    return record


def main():
    global ROOT, OUT, CURATED
    parser = argparse.ArgumentParser(description="Build medguide drug index and detail shards.")
    parser.add_argument(
        "--dataset",
        default=r"D:\tmp-cpm-ddi-kg",
        help="CPM-DDI-KG 仓库本地路径（含 tables/details.jsonl.gz）",
    )
    args = parser.parse_args()
    ROOT = Path(args.dataset).resolve()
    OUT = BASE / "data"
    CURATED = OUT / "drugs.json"
    if not (ROOT / "tables" / "details.jsonl.gz").exists():
        raise SystemExit(f"找不到 {ROOT / 'tables' / 'details.jsonl.gz'}，请先克隆 CPM-DDI-KG")
    if not CURATED.exists():
        raise SystemExit(f"找不到 {CURATED}，请保留旧版人工整理条目作为底稿")

    OUT.mkdir(parents=True, exist_ok=True)
    details_dir = OUT / "drug-details"
    details_dir.mkdir(parents=True, exist_ok=True)

    curated = json.loads(CURATED.read_text(encoding="utf-8"))
    curated_records = curated.get("records", [])
    for r in curated_records:
        r["product_type"] = "drug"
        r["approval_number_type"] = "国药准字"
        r["review_level"] = r.get("review_level") or "public_label"
        r["detail_shard"] = ""

    seen_approval = {clean(r.get("approval_number"), 60) for r in curated_records if clean(r.get("approval_number"), 60)}
    seen_name_spec = {
        (clean(r.get("drug_name"), 120), clean(r.get("strength"), 100))
        for r in curated_records if not clean(r.get("approval_number"), 60)
    }

    dataset = []
    skipped_dup = 0
    with gzip.open(ROOT / "tables" / "details.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            obj = json.loads(line)
            data = obj.get("data", {})
            instructions = data.get("medicineInstructionsList") or []
            if not instructions:
                continue
            ins = instructions[0]
            rule = data.get("medicineRule") or {}
            rec = build_dataset_record(ins, rule, obj.get("medicineName", ""))
            if not rec:
                continue
            approval = clean(rec["approval_number"], 60)
            name_spec = (clean(rec["drug_name"], 120), clean(rec["strength"], 100))
            if approval in seen_approval or (not approval and name_spec in seen_name_spec):
                skipped_dup += 1
                continue
            seen_approval.add(approval)
            dataset.append(rec)

    # 索引保留检索、筛选和分类需要的字段；详情仍按分片懒加载。
    index_records = []
    for r in curated_records:
        item = index_item(r)
        item["detail_shard"] = ""
        index_records.append(item)
    for r in dataset:
        index_records.append(index_item(r))

    category_counts = {item["id"]: 0 for item in CATEGORY_DEFS}
    for item in index_records:
        for category in item.get("categories", []):
            if category in category_counts:
                category_counts[category] += 1

    index = {
        "version": 3,
        "updated_at": TODAY,
        "approved_count": len(index_records),
        "pending_count": 0,
        "source": {
            "name": SOURCE_NAME,
            "url": SOURCE_URL,
            "license": "CC-BY-4.0",
        },
        "categories": [
            {
                "id": item["id"],
                "name": item["name"],
                "icon": item["icon"],
                "count": category_counts[item["id"]],
            }
            for item in CATEGORY_DEFS
            if category_counts[item["id"]] > 0
        ],
        "records": index_records,
    }
    (OUT / "drugs-index.json").write_text(
        json.dumps(index, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    index_raw = (OUT / "drugs-index.json").read_bytes()
    (OUT / "drugs-index.json.gz").write_bytes(gzip.compress(index_raw, 6))

    # 人工整理条目没有详情分片，单独打包完整说明书，前端按 drug_id 懒加载。
    curated_payload = {
        "version": 1,
        "updated_at": TODAY,
        "records": curated_records,
    }
    (OUT / "curated-details.json").write_text(
        json.dumps(curated_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    shards = {}
    for r in dataset:
        shards.setdefault(r["detail_shard"], []).append(r)
    for shard, records in shards.items():
        payload = {
            "version": 1,
            "updated_at": TODAY,
            "records": records,
        }
        (details_dir / f"{shard}.json").write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )

    print(json.dumps({
        "curated": len(curated_records),
        "dataset_added": len(dataset),
        "skipped_duplicate": skipped_dup,
        "index_total": len(index_records),
        "shards": len(shards),
        "index_mb": round((OUT / "drugs-index.json").stat().st_size / 1024 / 1024, 2),
        "index_gzip_mb": round((OUT / "drugs-index.json.gz").stat().st_size / 1024 / 1024, 2),
        "details_mb": round(sum(p.stat().st_size for p in details_dir.glob("*.json")) / 1024 / 1024, 2),
        "largest_shard_kb": round(max(p.stat().st_size for p in details_dir.glob("*.json")) / 1024, 1),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
