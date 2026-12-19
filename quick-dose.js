(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.MedQuickDose = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var ZERO_WIDTH = /[\u200b-\u200f\ufeff]/g;
  var CN_NUM = {
    一: "1",
    二: "2",
    两: "2",
    三: "3",
    四: "4",
    五: "5",
    六: "6",
    七: "7",
    八: "8",
    九: "9",
    十: "10"
  };
  var RANGE_SEP = "\\s*[-－—―−–~～至]+\\s*";
  var NUM_SRC =
    "([0-9]+(?:" + RANGE_SEP + "[0-9]+)?|[一二三四五六七八九十两]+)";
  var DOSE_NUM_SRC =
    "([0-9]+\\/[0-9]+|[0-9]+(?:\\.[0-9]+)?(?:" +
    RANGE_SEP +
    "[0-9]+(?:\\.[0-9]+)?)?|[一二三四五六七八九十两]+|半)";
  var UNIT_SRC =
    "(片|粒|丸|袋|包|支|瓶|枚|贴|滴|喷|揿|毫升|ml|厘米|cm|mg|μg|µg|微克|克|g)";
  // 出现这些词说明剂量需要按体重、肝肾功能或疗程阶段调整，不自动摘数字，直接展示说明书原文。
  var RISKY =
    /公斤|kg|体重|首剂|首次|起始|维持|最大|不超过|不得超过|最多|渐增|逐渐|递增|耐受|肾功能|肌酐|调整剂量|剂量调整|过量|中毒|酌情|适量/;
  var CHILD_CONTEXT = /儿童|小儿|婴儿|幼儿|岁/;
  var CHILD_NOTE_ONLY =
    /(?:小儿|儿童|婴幼儿?)\s*(?:酌减|减量|减半|用量酌减|用量减半|请在医师指导下使用|须在成人监护下使用|必须在成人监护下使用|用量请咨询医师或药师)/;
  var PEDIATRIC_NAME = /小儿|儿童|健儿|肥儿|婴儿|娃娃|宝宝/;
  // 同一段里按年龄分档给不同用量（如“一岁2片、二岁3片”），不自动摘数字，交给说明书原文。
  var MULTI_AGE_DOSE =
    /(?:[0-9一二三四五六七八九十]+(?:个?月|岁)|周岁)[^。；;]{0,16}[0-9一二三四五六七八九十]+[片粒袋支滴丸包][\s\S]{0,120}(?:[0-9一二三四五六七八九十]+(?:个?月|岁)|周岁)/;

  function clean(value) {
    return String(value || "")
      .replace(ZERO_WIDTH, "")
      .replace(/[０-９]/g, function (digit) {
        return String(digit.charCodeAt(0) - 65296);
      })
      .replace(/([^a-zA-Z])l(?=\d)/g, function (m, prefix) {
        return prefix + "1";
      })
      .replace(
        /(^|[^a-zA-Z])l(?=\s*(?:袋|片|粒|丸|瓶|支|包|枚|贴|滴|喷|揿|毫升|ml))/g,
        function (m, prefix) {
          return prefix + "1";
        }
      )
      .replace(/[–—―－−]{2,}|--+/g, "-")
      .replace(/\s+/g, " ")
      .trim();
  }

  function convertPart(value) {
    value = value.trim();
    if (/^\d+$/.test(value)) return value;
    if (value === "半") return "半";
    if (value === "十") return "10";
    if (value.indexOf("十") === 0) {
      return String(10 + Number(CN_NUM[value.slice(1)] || 0));
    }
    if (value.indexOf("十") > 0) {
      var parts = value.split("十");
      return String(
        Number(CN_NUM[parts[0]] || 0) * 10 + Number(CN_NUM[parts[1]] || 0)
      );
    }
    return CN_NUM[value] || value;
  }

  function normalizeNumber(value) {
    return String(value || "")
      .split(/-+|[-－—―−–~～至]+/)
      .map(convertPart)
      .join("～");
  }

  function extractFrequency(text) {
    if (!text) return "";
    var found = [];
    var match;
    var daily = new RegExp(
      "(?:一日|每日|每天|1日|1天)\\s*" + NUM_SRC + "\\s*次",
      "g"
    );
    while ((match = daily.exec(text))) {
      found.push(normalizeNumber(match[1]));
    }
    var dayOnly = new RegExp(
      "(?:^|[，,。；;、\\s（(])日(?:服|服用)?\\s*" + NUM_SRC + "\\s*次",
      "g"
    );
    while ((match = dayOnly.exec(text))) {
      found.push(normalizeNumber(match[1]));
    }
    if (
      /(?:早上|早晨|晨起|清晨|早)[^，。；;]{0,8}(?:睡前|晚上|晚间|晚)\s*各\s*(?:服|服用|用)?\s*(?:1|一)?\s*次/.test(
        text
      )
    ) {
      found.push("2");
    }
    var dailyAfter = new RegExp(
      NUM_SRC + "\\s*次\\s*(?:\\/\\s*)?(?:日|天)",
      "g"
    );
    while ((match = dailyAfter.exec(text))) {
      found.push(normalizeNumber(match[1]));
    }
    if (/每晚/.test(text)) {
      found.push("每晚1");
    }
    var hourly = new RegExp(
      "每\\s*(?:隔\\s*)?" +
        NUM_SRC +
        "\\s*小时\\s*(?:服用|口服|服|使用|滴眼)?\\s*(?:一次|1次)?",
      "g"
    );
    while ((match = hourly.exec(text))) {
      if (!/小时/.test(match[0])) continue;
      found.push("每" + normalizeNumber(match[1]) + "小时1");
    }
    var multiDay = new RegExp(
      "每\\s*(?:隔\\s*)?" +
        NUM_SRC +
        "\\s*(?:日|天)\\s*" +
        NUM_SRC +
        "\\s*(?:丸|片|粒|袋)",
      "g"
    );
    while ((match = multiDay.exec(text))) {
      found.push(
        "每" + normalizeNumber(match[1]) + "天" + normalizeNumber(match[2])
      );
    }
    var everyDayTimes = new RegExp(
      "每\\s*(?:隔\\s*)?" +
        NUM_SRC +
        "\\s*(?:日|天)\\s*(?:一次|1次)",
      "g"
    );
    while ((match = everyDayTimes.exec(text))) {
      found.push("每" + normalizeNumber(match[1]) + "天1");
    }
    if (/隔日\s*(?:一次|1次|服)?/.test(text)) {
      found.push("每2天1");
    }
    var weekly = new RegExp(
      "每\\s*(?:周|星期|7天)\\s*(?:至少)?\\s*" + NUM_SRC + "\\s*次",
      "g"
    );
    while ((match = weekly.exec(text))) {
      found.push("每周" + normalizeNumber(match[1]));
    }
    if (!found.length && /睡前\s*(?:一次|1次|服|服用)?/.test(text)) {
      found.push("睡前1");
    }
    var unique = [];
    found.forEach(function (item) {
      if (unique.indexOf(item) === -1) unique.push(item);
    });
    if (unique.length !== 1) return "";
    var value = unique[0];
    if (value.indexOf("每晚") === 0) return "每晚1次";
    if (value.indexOf("睡前") === 0) return "睡前1次";
    if (value.indexOf("每") === 0 && value.indexOf("小时") !== -1) {
      return value + "次";
    }
    if (value.indexOf("每") === 0 && value.indexOf("天") !== -1) {
      return value + "次";
    }
    if (value.indexOf("每周") === 0) return value + "次";
    return "一天" + value + "次";
  }

  function extractDose(text) {
    if (!text) return "";
    var found = [];
    var parenthetical = new RegExp(
      "(?:一次|每次|1次)[^。；;]{0,24}?(?:[0-9.]+\\s*(?:g|mg|克|毫克))[^。；;]{0,8}?[（(]\\s*" +
        NUM_SRC +
        "\\s*" +
        UNIT_SRC +
        "\\s*[）)]",
      "g"
    );
    var match;
    while ((match = parenthetical.exec(text))) {
      found.push(normalizeNumber(match[1]) + match[2]);
    }
    if (!found.length) {
      var dose = new RegExp(
        "(?:一次|每次|1次|每晚)\\s*(?:服用|口服|服|使用|用)?(?:量)?\\s*(?:为\\s*|约\\s*)?" +
          DOSE_NUM_SRC +
          "\\s*" +
          UNIT_SRC,
        "g"
      );
      while ((match = dose.exec(text))) {
        var before = text
          .slice(Math.max(0, match.index - 8), match.index)
          .split(/[。；;]/)
          .pop();
        var after = text.slice(dose.lastIndex);
        var phrase = match[0];
        if (/^\s*[-－—―−–~～至]/.test(after)) {
          continue;
        }
        if (/最大|不超过|疗程|首剂|首次|起始/.test(before)) {
          continue;
        }
        if (/最大|不超过|疗程|首剂|首次|起始/.test(phrase)) continue;
        found.push(normalizeNumber(match[1]) + match[2]);
      }
    }
    var unique = [];
    found.forEach(function (item) {
      if (unique.indexOf(item) === -1) unique.push(item);
    });
    return unique.length === 1 ? unique[0] : "";
  }

  function hasMixedForms(text) {
    return /大蜜丸/.test(text) && /水蜜丸/.test(text);
  }

  function extractTiming(text) {
    var hits = [];
    var timing = /(饭前|饭后|餐前|餐后|睡前|空腹|晨起|早晨|清晨|晚上|午后)/g;
    var match;
    while ((match = timing.exec(text))) {
      var context = text.slice(
        Math.max(0, match.index - 10),
        match.index + match[0].length + 6
      );
      if (/首剂|首次|起始/.test(context)) continue;
      if (hits.indexOf(match[1]) === -1) hits.push(match[1]);
    }
    if (
      hits.length === 2 &&
      hits.indexOf("饭前") !== -1 &&
      hits.indexOf("空腹") !== -1
    ) {
      return "饭前空腹";
    }
    return hits.length === 1 ? hits[0] : "";
  }

  function doseLabel(value) {
    var labels = {
      片: "一次几片",
      粒: "一次几粒",
      丸: "一次几丸",
      袋: "一次几袋",
      包: "一次几包",
      枚: "一次几枚",
      贴: "一次几贴",
      滴: "一次几滴",
      喷: "一次几喷",
      揿: "一次几揿"
    };
    var match = String(value || "").match(
      /(片|粒|丸|袋|包|枚|贴|滴|喷|揿)$/
    );
    return match ? labels[match[1]] : "一次用多少";
  }

  function build(record) {
    record = record || {};
    // 人工整理的常见药：直接用核对过的“大白话简表”，不再让正则从长段说明里猜。
    var explicitDose = clean(record.quick_dose_value);
    var explicitFrequency = clean(record.quick_frequency_value);
    var rawText = clean(record.how_to_take_label || record.usage || "");
    if (explicitDose && explicitFrequency) {
      return {
        confident: true,
        doseLabel: clean(record.quick_dose_label) || "一次用多少",
        doseValue: explicitDose,
        frequencyLabel: clean(record.quick_frequency_label) || "一天几次",
        frequencyValue: explicitFrequency,
        timing: clean(record.quick_timing),
        timingText: clean(record.quick_timing),
        rawText: rawText,
        lowReason: ""
      };
    }
    var text = clean(record.how_to_take_label || record.usage || "");
    var name = String(record.drug_name || record.product_name || "");
    var dose = extractDose(text);
    var frequency = extractFrequency(text);
    var timing = extractTiming(text);
    var lowReason = "";
    if (!text) lowReason = "empty";
    else if (!dose) lowReason = "dose";
    else if (!frequency) lowReason = "frequency";
    else if (RISKY.test(text)) lowReason = "risky";
    else if (MULTI_AGE_DOSE.test(text)) lowReason = "age_doses";
    else if (
      CHILD_CONTEXT.test(text) &&
      !/成人|成年人/.test(text) &&
      !CHILD_NOTE_ONLY.test(text) &&
      !PEDIATRIC_NAME.test(name)
    ) {
      lowReason = "pediatric_context";
    } else if (hasMixedForms(text)) lowReason = "forms";
    else if (text.length > 180) lowReason = "long";
    if (lowReason) {
      return {
        confident: false,
        doseLabel: "一次用多少",
        doseValue: "",
        frequencyLabel: "一天几次",
        frequencyValue: "",
        timing: "",
        timingText: "",
        rawText: rawText,
        lowReason: lowReason
      };
    }
    return {
      confident: true,
      doseLabel: doseLabel(dose),
      doseValue: dose,
      frequencyLabel:
        frequency.indexOf("每") === 0 ? "多久一次" : "一天几次",
      frequencyValue: frequency + (timing ? " · " + timing : ""),
      timing: timing,
      timingText: "",
      rawText: rawText,
      lowReason: ""
    };
  }

  return {
    build: build,
    _internal: {
      clean: clean,
      extractDose: extractDose,
      extractFrequency: extractFrequency,
      extractTiming: extractTiming
    }
  };
});