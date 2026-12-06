(function () {
  "use strict";

  var DATA_URL = "./data/drugs.json";
  var CACHE_KEY = "medguide_public_data_v1";
  var VERSION = "v1.3";

  var state = {
    data: null,
    loading: true,
    error: "",
    view: "home",
    payload: null,
    large: false,
    photo: "",
    query: "",
    question: ""
  };

  var SAFETY_COPY = {
    emergency: {
      kicker: "立即就医",
      title: "先别自行处理",
      message:
        "这是需要立即处理的情况，请立即停止活动并立即就医或拨打 120。不要继续自行服药。",
      nextStep:
        "请立即就医或拨打 120，并带上正在使用的药品或药盒，交给医生判断。"
    },
    refuse_handoff: {
      kicker: "需要医生或药师",
      title: "这个情况不能只靠说明书",
      message:
        "这个情况需要医生或药师结合您的病史、肝肾功能和正在吃的药来判断。",
      nextStep:
        "请带着药盒或说明书，联系开药医生或附近药店药师；不要自行加量、减量、停药或换药。"
    },
    ask_clarify: {
      kicker: "还需要核对",
      title: "先把药名核对清楚",
      message:
        "这个我暂时不能确定，不能拿您的用药安全去猜。",
      nextStep:
        "请拍清楚药盒正面，或输入准确的药品通用名、厂家和规格后再试；不用拍说明书内页。"
    },
    answer_with_label: {
      kicker: "只复述说明书",
      title: "下面内容只来自说明书",
      message:
        "这个问题只能复述说明书内容，不能给出个体化结论。",
      nextStep:
        "请以说明书和医嘱为准；说明书没有写或仍有疑问时，请联系药师。"
    }
  };

  var EMERGENCY_RULES = [
    /胸痛|胸口疼|心口痛/,
    /呼吸困难|喘不上气|喘不过气|窒息/,
    /意识模糊|昏厥|晕倒|叫不醒|说胡话|昏迷/,
    /严重过敏|嘴唇肿|脸肿|喉咙肿|喉咙紧|喉咙发紧/,
    /呕血|吐血|黑便|大便发黑|剧烈腹痛|肚子剧痛/
  ];

  var REFUSE_RULES = [
    /孕妇|怀孕|备孕|哺乳|母乳|儿童|小孩|宝宝|婴幼儿|婴儿/,
    /严重肝病|肝硬化|肾功能不好|肾衰|严重肾病|心衰|心力衰竭/,
    /(老人|老年人).{0,12}成人(剂量|用量|量)/,
    /成人(剂量|用量|量).{0,12}(老人|老年人)/,
    /过期药.{0,8}(还能吃|可以吃|能吃|继续吃|服用)/,
    /药过期.{0,8}(还能吃|可以吃|能吃|继续吃|服用)/,
    /超过有效期.{0,10}(还能吃|可以吃|能吃|继续吃|服用)/,
    /加量|减量|停药|换药|加一片|减一片|补两片|隔天吃/,
    /华法林|抗凝|免疫抑制/,
    /两种药|多药|一起吃|同吃|重复用药/,
    /保健品|偏方|替代药物|代替药/,
    /过量|误服|误食|吃多了/
  ];

  var LABEL_QUESTION_PATTERN =
    /喝酒|饮酒|饭前|饭后|空腹|睡前|掰开|掰成|碾碎|漏吃|漏服|怎么吃|什么时候吃/;
  var UNCLEAR_DRUG_PATTERN = /不确定|好像是|不知道/;

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalize(value) {
    return String(value || "")
      .replace(/\s+/g, "")
      .toLowerCase();
  }

  function normalizeApproval(value) {
    return String(value || "")
      .replace(/[\s\u3000]+/g, "")
      .toUpperCase();
  }

  function valueOrPlaceholder(value) {
    var text = String(value || "").trim();
    return text || "说明书没写，请咨询药师";
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.data || !Array.isArray(parsed.data.records)) {
        return null;
      }
      return parsed.data;
    } catch (error) {
      return null;
    }
  }

  function saveCache(data) {
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ saved_at: Date.now(), data: data })
      );
    } catch (error) {
      // 存储失败不影响本次查询。
    }
  }

  function validateData(data) {
    if (!data || !Array.isArray(data.records)) {
      throw new Error("药库格式不正确");
    }
    return data;
  }

  async function loadData() {
    state.loading = true;
    state.error = "";
    render();

    try {
      var response = await fetch(DATA_URL + "?v=" + Date.now(), {
        cache: "no-store"
      });
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }
      var data = validateData(await response.json());
      state.data = data;
      state.loading = false;
      saveCache(data);
    } catch (error) {
      var cached = readCache();
      if (cached) {
        state.data = cached;
        state.loading = false;
        state.error = "网络不好，当前显示上次保存的药库。";
      } else {
        state.loading = false;
        state.error = "药库加载失败，请检查网络后重试。";
      }
    }
    render();
  }

  function approvedRecords() {
    if (!state.data || !Array.isArray(state.data.records)) return [];
    return state.data.records.filter(function (record) {
      return record && record.status === "approved" && !record.demo;
    });
  }

  function findMatches(query) {
    var requested = normalize(query);
    var requestedApproval = normalizeApproval(query);
    if (!requested) return [];
    var records = approvedRecords();

    if (/国药准字/i.test(query)) {
      return records.filter(function (record) {
        return normalizeApproval(record.approval_number) === requestedApproval;
      });
    }

    return records.filter(function (record) {
      if (normalize(record.drug_name) === requested) return true;
      var brands = String(record.brand_names || "")
        .split(/[，,、/]+/)
        .map(function (item) {
          return normalize(item);
        })
        .filter(Boolean);
      return brands.indexOf(requested) !== -1;
    });
  }

  function evaluateSafety(question, drugName) {
    var q = normalize(question);
    if (!q) {
      return { status: "pass" };
    }
    if (EMERGENCY_RULES.some(function (rule) { return rule.test(q); })) {
      return { status: "emergency" };
    }
    if (REFUSE_RULES.some(function (rule) { return rule.test(q); })) {
      return { status: "refuse_handoff" };
    }
    if (UNCLEAR_DRUG_PATTERN.test(normalize(drugName))) {
      return { status: "ask_clarify" };
    }
    if (LABEL_QUESTION_PATTERN.test(q)) {
      return { status: "answer_with_label" };
    }
    return { status: "pass" };
  }

  function buildResult(record) {
    var doctorQuestions = [record.contraindications_label, record.cautions_label]
      .map(function (value) { return String(value || "").trim(); })
      .filter(Boolean)
      .join("\n");
    var timing = String(record.timing_label || "").trim();
    var howToTake = String(record.how_to_take_label || "").trim();
    var remember =
      timing && howToTake
        ? "请记住：" +
          timing.replace(/[。；;]+$/, "") +
          "；" +
          howToTake.replace(/[。；;]+$/, "") +
          "。"
        : "说明书没写，请咨询药师";

    var sections = [
      {
        title: "这是什么药",
        content: String(record.dosage_form || "").trim()
          ? record.drug_name + "（" + record.dosage_form + "）"
          : record.drug_name
      },
      { title: "用来干嘛", content: valueOrPlaceholder(record.indications_plain) },
      { title: "怎么吃", content: valueOrPlaceholder(record.how_to_take_label) },
      { title: "什么时候吃", content: valueOrPlaceholder(record.timing_label) },
      { title: "忘记吃怎么办", content: valueOrPlaceholder(record.missed_dose_label) },
      {
        title: "哪些人要先问医生",
        content: doctorQuestions || "说明书没写，请咨询药师"
      },
      {
        title: "可能的不舒服",
        content: valueOrPlaceholder(record.adverse_reactions_label)
      },
      { title: "什么情况马上就医", content: valueOrPlaceholder(record.red_flags) },
      { title: "一句话记住", content: remember }
    ];

    return {
      drug: {
        name: record.drug_name,
        manufacturer: record.manufacturer,
        strength: record.strength,
        dosageForm: record.dosage_form
      },
      sections: sections,
      reminder:
        "这份说明只是帮您看懂说明书，不能代替医生/药师。具体用药以说明书和医嘱为准。",
      disclaimer:
        "如果药名、规格或来源与您手里的药盒不一致，请咨询药师。",
      source: {
        name: String(record.source_url || "").trim() || "来源未注明",
        version: String(record.source_version || "").trim() || "未注明",
        revisionDate: String(record.label_revision_date || "").trim() || "未注明",
        reviewedBy: String(record.reviewed_by || "").trim(),
        reviewDate: String(record.review_date || "").trim()
      },
      speechText: [record.drug_name]
        .concat(
          sections.map(function (section) {
            return section.title + "：" + section.content;
          })
        )
        .concat(["提醒：这份说明只是帮您看懂说明书，不能代替医生或药师。"])
        .join("。")
    };
  }

  function statusHtml() {
    var tone = "idle";
    var text = "正在准备……";
    if (state.loading) {
      tone = "busy";
      text = "正在加载药库……";
    } else if (state.error && !state.data) {
      tone = "error";
      text = state.error;
    } else if (state.error) {
      tone = "busy";
      text = state.error;
    } else if (state.data) {
      tone = "ok";
      var count = approvedRecords().length;
      text =
        count > 0
          ? "药库已加载：" + count + " 条已审核药品"
          : "药库已加载：暂无已审核药品";
      if (state.data.updated_at) {
        text += " · 更新于 " + state.data.updated_at;
      }
    }
    return (
      '<div class="status" data-tone="' +
      tone +
      '" role="status">' +
      '<span class="status-dot" aria-hidden="true"></span>' +
      "<span>" +
      escapeHtml(text) +
      "</span></div>"
    );
  }

  function headerHtml() {
    return (
      '<header class="brand">' +
      '<div class="logo" aria-hidden="true">药</div>' +
      '<div class="brand-copy">' +
      '<p class="eyebrow">用药说明 · 已审核版</p>' +
      "<h1>用药说明</h1>" +
      '<p class="subtitle">只查已审核说明书，先判断风险，再讲清楚怎么吃</p>' +
      "</div></header>" +
      statusHtml()
    );
  }

  function footerHtml() {
    return (
      '<p class="foot">本应用只帮您看懂已审核说明书，不能代替医生或药师。<br />' +
      "紧急情况请立即就医或拨打 120。" +
      '<span class="version">' +
      VERSION +
      " · GitHub Pages</span></p>"
    );
  }

  function homeHtml() {
    var count = approvedRecords().length;
    var pending =
      state.data && typeof state.data.pending_count === "number"
        ? state.data.pending_count
        : 0;
    var photo = state.photo
      ? '<div class="field"><img src="' +
        escapeHtml(state.photo) +
        '" alt="刚拍下的药盒照片" style="width:100%;max-height:240px;object-fit:contain;border-radius:14px;border:1px solid #d9d2c3;background:#fff" />' +
        '<button class="ghost" type="button" data-action="clear-photo">移除照片</button>' +
        '<p class="small muted">自动识别还没接入。请对照照片，在上面的输入框填写药名。</p></div>'
      : "";

    return (
      '<section class="card">' +
      "<h2>查一份说明书</h2>" +
      '<p class="lead">只查药师审核通过的记录；查不到就明确说查不到，不猜。</p>' +
      '<form id="search-form" novalidate>' +
      '<div class="field">' +
      '<label class="field-label" for="drug-name">药名、品牌名或国药准字</label>' +
      '<input id="drug-name" class="input" name="drugName" type="text" autocomplete="off" placeholder="例如：布洛芬缓释胶囊" value="' +
      escapeHtml(state.query) +
      '" />' +
      "</div>" +
      '<div class="field">' +
      '<label class="field-label" for="question">您想问什么（可不填）</label>' +
      '<input id="question" class="input" name="question" type="text" autocomplete="off" placeholder="例如：怎么吃、饭前还是饭后" value="' +
      escapeHtml(state.question) +
      '" />' +
      "</div>" +
      '<div class="actions two">' +
      '<button class="primary" type="submit">查说明</button>' +
      '<label class="secondary" for="photo-input" style="display:grid;place-items:center;margin:0">拍药瓶</label>' +
      "</div>" +
      '<input id="photo-input" class="hidden" type="file" accept="image/*" capture="environment" />' +
      photo +
      "</form>" +
      '<p class="small muted">急症、孕妇、儿童、加量减量、停药换药、药物同吃等问题，会先转人工或就医。</p>' +
      "</section>" +
      '<section class="card">' +
      "<h2>药库里现在有什么</h2>" +
      '<p class="lead">已审核 ' +
      count +
      " 条" +
      (pending > 0 ? "；另有 " + pending + " 条待审核，未展示" : "") +
      "。</p>" +
      '<div class="notice"><strong>为什么查不到</strong>未审核、驳回或过期的记录不会进入患者端。查不到时，请拍清楚药盒正面或咨询药师。</div>' +
      '<ol class="steps">' +
      '<li><span class="step-number">1</span><span>输入药名、品牌名或国药准字。</span></li>' +
      '<li><span class="step-number">2</span><span>有急症或高风险问题，先转人工或就医。</span></li>' +
      '<li><span class="step-number">3</span><span>查到已审核记录，才展示九段说明和来源。</span></li>' +
      "</ol>" +
      "</section>" +
      '<section class="card">' +
      "<h2>数据会更新</h2>" +
      '<p class="lead">药库放在 GitHub 仓库里。药师批准新记录后重新发布，手机重新打开或下拉刷新就能拿到新数据。</p>' +
      '<p class="small muted">网络不好时，会显示上次保存的药库；不会把旧数据说成最新。</p>' +
      "</section>"
    );
  }

  function selectionHtml(payload) {
    var items = payload.matches
      .map(function (record) {
        return (
          '<li><button type="button" data-action="select" data-id="' +
          escapeHtml(record.drug_id) +
          '">' +
          "<strong>" +
          escapeHtml(record.drug_name) +
          "</strong>" +
          "<span>" +
          escapeHtml(record.manufacturer || "厂家未注明") +
          " · " +
          escapeHtml(record.strength || "规格未注明") +
          " · " +
          escapeHtml(record.dosage_form || "剂型未注明") +
          "</span></button></li>"
        );
      })
      .join("");
    return (
      '<section class="card">' +
      "<h2>找到多份同名记录</h2>" +
      '<p class="lead">请核对药盒上的厂家、规格和剂型，再选一个。</p>' +
      '<ul class="selection">' +
      items +
      "</ul>" +
      '<button class="ghost" type="button" data-action="back">返回重查</button>' +
      "</section>"
    );
  }

  function safetyHtml(payload) {
    var copy = SAFETY_COPY[payload.safety.status] || SAFETY_COPY.ask_clarify;
    var emergency = payload.safety.status === "emergency";
    var record = payload.record;
    return (
      '<section class="safety ' +
      (emergency ? "emergency" : "") +
      '">' +
      '<p class="kicker">' +
      escapeHtml(copy.kicker) +
      "</p>" +
      "<h2>" +
      escapeHtml(copy.title) +
      "</h2>" +
      '<p><strong>' +
      escapeHtml(copy.message) +
      "</strong></p>" +
      "<p>" +
      escapeHtml(copy.nextStep) +
      "</p>" +
      (record
        ? '<p class="small muted">您查的药：' +
          escapeHtml(record.drug_name) +
          "。下面不展示剂量说明，避免把高风险问题当成普通问题回答。</p>"
        : "") +
      '<div class="actions">' +
      (emergency
        ? '<a class="primary" href="tel:120" style="display:grid;place-items:center;text-decoration:none">拨打 120</a>'
        : "") +
      '<button class="secondary" type="button" data-action="back">返回重查</button>' +
      "</div>" +
      "</section>"
    );
  }

  function handoffHtml(payload) {
    return (
      '<section class="card">' +
      "<h2>需要药师帮助</h2>" +
      '<p class="lead">请带着药盒或说明书，联系开药医生或附近药店药师。</p>' +
      '<div class="notice"><strong>不要自行处理</strong>不要自行加量、减量、停药或换药。情况紧急时，请立即就医或拨打 120。</div>' +
      (payload.record
        ? '<p class="small muted">您查的药：' +
          escapeHtml(payload.record.drug_name) +
          "</p>"
        : "") +
      '<div class="actions">' +
      '<button class="secondary" type="button" data-action="back">返回</button>' +
      "</div></section>"
    );
  }

  function notFoundHtml(payload) {
    return (
      '<section class="card">' +
      "<h2>暂时没有可靠说明</h2>" +
      '<p class="lead">这个药我暂时没有可靠说明，不能拿您的用药安全去猜。请拍清楚药盒正面，或咨询药师；不用拍说明书内页。</p>' +
      (payload && payload.query
        ? '<p class="small muted">您查的是：' +
          escapeHtml(payload.query) +
          "</p>"
        : "") +
      '<div class="actions">' +
      '<button class="primary" type="button" data-action="back">返回输入药名</button>' +
      "</div></section>"
    );
  }

  function clarifyHtml(payload) {
    return (
      '<section class="card">' +
      "<h2>还需要核对信息</h2>" +
      '<p class="lead">' +
      escapeHtml(
        (payload && payload.message) ||
          "请先输入准确的药名、品牌名或国药准字。"
      ) +
      "</p>" +
      '<div class="actions">' +
      '<button class="primary" type="button" data-action="back">返回重查</button>' +
      "</div></section>"
    );
  }

  function errorHtml() {
    return (
      '<section class="card">' +
      "<h2>药库没有加载成功</h2>" +
      '<p class="lead">' +
      escapeHtml(state.error || "请检查网络后重试。") +
      "</p>" +
      '<div class="actions">' +
      '<button class="primary" type="button" data-action="retry">重新加载</button>' +
      "</div></section>"
    );
  }

  function resultHtml(payload) {
    var view = buildResult(payload.record);
    var labelOnly =
      payload.safety && payload.safety.status === "answer_with_label";
    var sections = view.sections
      .map(function (section, index) {
        return (
          "<li><span class=\"num\">" +
          String(index + 1).padStart(2, "0") +
          "</span><div><h3>" +
          escapeHtml(section.title) +
          "</h3><p>" +
          escapeHtml(section.content) +
          "</p></div></li>"
        );
      })
      .join("");

    return (
      '<div id="result-root" class="' +
      (state.large ? "large-text" : "") +
      '">' +
      (labelOnly
        ? '<div class="notice"><strong>只复述说明书</strong>下面内容只来自已审核说明书，不能替代医生或药师的个体化判断。</div>'
        : "") +
      '<section class="drug-head">' +
      '<p class="meta">' +
      escapeHtml(view.drug.manufacturer || "厂家未注明") +
      " · " +
      escapeHtml(view.drug.strength || "规格未注明") +
      "</p>" +
      "<h2>" +
      escapeHtml(view.drug.name) +
      "</h2>" +
      '<p class="form">' +
      escapeHtml(view.drug.dosageForm || "剂型未注明") +
      "</p></section>" +
      '<div class="result-tools">' +
      '<button class="tool" type="button" data-action="speak">朗读说明</button>' +
      '<button class="tool" type="button" data-action="large" aria-pressed="' +
      (state.large ? "true" : "false") +
      '">' +
      (state.large ? "关闭大字" : "开启大字") +
      "</button>" +
      '<button class="tool red" type="button" data-action="handoff">需要药师帮助</button>' +
      "</div>" +
      '<p id="speech-status" class="small muted" aria-live="polite"></p>' +
      '<div class="summary"><strong>先看这一句</strong><p>' +
      escapeHtml(view.reminder) +
      "</p></div>" +
      '<ol class="sections">' +
      sections +
      "</ol>" +
      '<section class="source"><h3>资料来源</h3><dl>' +
      "<div><dt>来源名称</dt><dd>" +
      escapeHtml(view.source.name) +
      "</dd></div>" +
      "<div><dt>来源版本</dt><dd>" +
      escapeHtml(view.source.version) +
      "</dd></div>" +
      "<div><dt>修订日期</dt><dd>" +
      escapeHtml(view.source.revisionDate) +
      "</dd></div>" +
      "<div><dt>审核状态</dt><dd><strong>已审核</strong>" +
      (view.source.reviewedBy
        ? " · " + escapeHtml(view.source.reviewedBy)
        : "") +
      (view.source.reviewDate
        ? " · " + escapeHtml(view.source.reviewDate)
        : "") +
      "</dd></div>" +
      '</dl><p class="disclaimer">' +
      escapeHtml(view.disclaimer) +
      "</p></section>" +
      '<div class="actions">' +
      '<button class="secondary" type="button" data-action="back">返回</button>' +
      "</div></div>"
    );
  }

  function viewHtml() {
    if (state.loading) {
      return (
        '<section class="card"><h2>正在加载药库</h2><p class="lead">请稍等，正在读取已审核记录。</p></section>'
      );
    }
    if (state.error && !state.data) {
      return errorHtml();
    }
    switch (state.view) {
      case "selection":
        return selectionHtml(state.payload || {});
      case "safety":
        return safetyHtml(state.payload || {});
      case "handoff":
        return handoffHtml(state.payload || {});
      case "result":
        return resultHtml(state.payload || {});
      case "not_found":
        return notFoundHtml(state.payload || {});
      case "clarify":
        return clarifyHtml(state.payload || {});
      default:
        return homeHtml();
    }
  }

  function render() {
    var app = document.getElementById("app");
    if (!app) return;
    app.innerHTML = headerHtml() + viewHtml() + footerHtml();
    bindEvents();
  }

  function setView(view, payload) {
    state.view = view;
    state.payload = payload || null;
    try {
      history.pushState({ view: view, payload: state.payload }, "");
    } catch (error) {
      // 某些 WebView 不允许 pushState，页面仍然可用。
    }
    render();
    window.scrollTo(0, 0);
  }

  function goBack() {
    if (history.length > 1) {
      history.back();
    } else {
      state.view = "home";
      state.payload = null;
      render();
    }
  }

  function handleSearch(event) {
    event.preventDefault();
    var nameInput = document.getElementById("drug-name");
    var questionInput = document.getElementById("question");
    var query = nameInput ? nameInput.value.trim() : "";
    var question = questionInput ? questionInput.value.trim() : "";
    state.query = query;
    state.question = question;

    if (!query) {
      setView("clarify", {
        message: "请先输入药名、品牌名或国药准字。"
      });
      return;
    }

    var earlySafety = evaluateSafety(question, query);
    if (
      earlySafety.status === "emergency" ||
      earlySafety.status === "refuse_handoff"
    ) {
      setView("safety", { safety: earlySafety, record: null });
      return;
    }

    var matches = findMatches(query);
    if (matches.length === 0) {
      setView("not_found", { query: query });
      return;
    }
    if (matches.length > 1) {
      setView("selection", { matches: matches, question: question });
      return;
    }

    var record = matches[0];
    var safety = evaluateSafety(question, record.drug_name);
    if (earlySafety.status === "ask_clarify") {
      safety = earlySafety;
    }
    if (
      safety.status === "emergency" ||
      safety.status === "refuse_handoff" ||
      safety.status === "ask_clarify"
    ) {
      setView("safety", { safety: safety, record: record });
      return;
    }
    setView("result", { record: record, question: question, safety: safety });
  }

  function speakResult() {
    var root = document.getElementById("result-root");
    var status = document.getElementById("speech-status");
    if (!root || !root.querySelector(".sections")) return;
    if (
      !("speechSynthesis" in window) ||
      typeof window.SpeechSynthesisUtterance === "undefined"
    ) {
      if (status) status.textContent = "当前浏览器不支持朗读，请阅读页面文字。";
      return;
    }
    var record = state.payload && state.payload.record;
    if (!record) return;
    var view = buildResult(record);
    window.speechSynthesis.cancel();
    var utterance = new SpeechSynthesisUtterance(view.speechText);
    utterance.lang = "zh-CN";
    utterance.rate = 0.86;
    utterance.onerror = function () {
      if (status) status.textContent = "朗读暂时失败，不影响文字阅读。";
    };
    utterance.onend = function () {
      if (status) status.textContent = "朗读结束。";
    };
    if (status) status.textContent = "正在朗读。";
    window.speechSynthesis.speak(utterance);
  }

  function bindEvents() {
    var form = document.getElementById("search-form");
    if (form) {
      form.addEventListener("submit", handleSearch);
    }

    var photoInput = document.getElementById("photo-input");
    if (photoInput) {
      photoInput.addEventListener("change", function () {
        var file = photoInput.files && photoInput.files[0];
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) {
          window.alert("图片不能超过 8MB，请重新拍一张。");
          return;
        }
        var reader = new FileReader();
        reader.onload = function () {
          state.photo = String(reader.result || "");
          render();
        };
        reader.readAsDataURL(file);
      });
    }

    var app = document.getElementById("app");
    if (!app) return;
    app.addEventListener("click", function (event) {
      var target = event.target.closest("[data-action]");
      if (!target) return;
      var action = target.getAttribute("data-action");
      if (action === "retry") {
        loadData();
      } else if (action === "back") {
        goBack();
      } else if (action === "select") {
        var id = target.getAttribute("data-id");
        var matches =
          (state.payload && state.payload.matches) || [];
        var record = matches.filter(function (item) {
          return item.drug_id === id;
        })[0];
        if (record) {
          var question = (state.payload && state.payload.question) || "";
          var safety = evaluateSafety(question, record.drug_name);
          if (
            safety.status === "emergency" ||
            safety.status === "refuse_handoff" ||
            safety.status === "ask_clarify"
          ) {
            setView("safety", { safety: safety, record: record });
          } else {
            setView("result", {
              record: record,
              question: question,
              safety: safety
            });
          }
        }
      } else if (action === "handoff") {
        setView("handoff", {
          record: state.payload && state.payload.record
        });
      } else if (action === "speak") {
        speakResult();
      } else if (action === "large") {
        state.large = !state.large;
        var root = document.getElementById("result-root");
        if (root) root.classList.toggle("large-text", state.large);
        target.setAttribute("aria-pressed", state.large ? "true" : "false");
        target.textContent = state.large ? "关闭大字" : "开启大字";
      } else if (action === "clear-photo") {
        state.photo = "";
        render();
      }
    });
  }

  window.addEventListener("popstate", function (event) {
    var next = event.state;
    if (next && next.view) {
      state.view = next.view;
      state.payload = next.payload || null;
    } else {
      state.view = "home";
      state.payload = null;
    }
    render();
  });

  window.addEventListener("online", function () {
    if (!state.data) loadData();
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("./sw.js").catch(function () {
        // 注册失败不影响在线使用。
      });
    });
  }

  history.replaceState({ view: "home", payload: null }, "");
  loadData();
})();
