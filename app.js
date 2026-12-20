(function () {
  "use strict";

  var IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);
  // @build:start —— 以下版本与数据标签由 tools/build.py 从 version.json 生成，禁止手改。
  var CDN_PRIMARY =
    "https://fastly.jsdelivr.net/gh/hangxi-12/medguide-app@data-v1.31.24/";
  var CDN_FALLBACK =
    "https://cdn.jsdelivr.net/gh/hangxi-12/medguide-app@data-v1.31.24/";
  var VERSION = "v1.31.29";
  var REV = "117";
  // @build:end
  var CDN_ROOT = CDN_PRIMARY;
  var DATA_MIRROR_URL = CDN_FALLBACK + "data/drugs-index.json.gz";
  var DATA_URL = IS_LOCAL
    ? "./data/drugs-index.json.gz"
    : CDN_ROOT + "data/drugs-index.json.gz";
  var DATA_FALLBACK_URL = "./data/drugs-index.json";
  var SUPPLEMENTS_URL = IS_LOCAL
    ? "./data/supplements.json"
    : CDN_ROOT + "data/supplements.json";
  var SUPPLEMENTS_FALLBACK_URL = "./data/supplements.json";
  var DETAILS_BASE = IS_LOCAL
    ? "./data/drug-details/"
    : CDN_ROOT + "data/drug-details/";
  var DETAILS_FALLBACK_BASE = "./data/drug-details/";
  var DRUG_IMAGES_URL = "./data/drug-images.json";
  var CURATED_DETAILS_URL = "./data/curated-details.json";

  // 按需语音代理（Cloudflare Pages Functions）：没有预生成音频的药品，点播时实时合成小鲸鱼语音并缓存。
  // 本地联调时走本地代理；线上走 Pages 地址（pages.dev 国内可直连，workers.dev 会被 DNS 污染）。
  var TTS_API_BASE = IS_LOCAL
    ? "http://127.0.0.1:8787"
    : "https://medguide-tts-pages.pages.dev";
  // 推荐混合版：开场一句 + 结尾用原版小鲸鱼原声切片（零积分），中间正文用免费 Edge TTS 晓伊活泼女声。
  // 正文分段放在 200 字以内，单段合成约 4–6 秒；播放当前段时提前预取下一段，衔接更顺。
  var TTS_CHUNK_LIMIT = 200;

  var STORAGE_CABINET = "medguide_cabinet_v1";
  var STORAGE_PLANS = "medguide_plans_v1";
  var STORAGE_RECENT = "medguide_recent_v1";
  var STORAGE_RECENT_SYMPTOM = "medguide_recent_symptom_v1";
  var STORAGE_BOX_PHOTOS = "medguide_box_photos_v1";
  var STORAGE_LARGE = "medguide_large_v1";
  var CATEGORY_PAGE_SIZE = 20;

  function readLargePreference() {
    try {
      var value = window.localStorage.getItem(STORAGE_LARGE);
      return value === null ? true : value === "1";
    } catch (error) {
      return true;
    }
  }

  // 历史遗留：全量药库索引约 9.5MB，从未成功写入 localStorage，启动时清理一次。
  try {
    window.localStorage.removeItem("medguide_public_data_v5");
  } catch (error) {
    // 清理失败不影响使用。
  }

  var state = {
    data: null,
    supplements: null,
    loading: true,
    error: "",
    notice: "",
    view: "home",
    mode: "drug",
    productFilter: "all",
    person: "成人",
    duration: "今天",
    payload: null,
    large: readLargePreference(),
    photo: "",
    photoOcr: { status: "idle", progress: 0, text: "", candidates: [], approval: "", error: "" },
    photoOcrToken: 0,
    ocrScriptPromise: null,
    query: "",
    question: "",
    symptom: "",
    speaking: false,
    speechToken: 0,
    speechAudio: null,
    speechPreload: null,
    detailCache: {},
    curatedDetails: {},
    curatedDetailsPromise: null,
    detailLoading: false,
    detailLoadingName: "",
    detailError: "",
    detailToken: 0,
    planCount: 0,
    planTimesDraft: [],
    cabinet: readJsonStore(STORAGE_CABINET, []),
    plans: readJsonStore(STORAGE_PLANS, {}),
    recent: readJsonStore(STORAGE_RECENT, []),
    recentSymptom: readJsonStore(STORAGE_RECENT_SYMPTOM, null),
    boxPhotos: readJsonStore(STORAGE_BOX_PHOTOS, {}),
    boxPhotoDrafts: {},
    drugImages: {},
    recordDetails: {},
    shardPromises: {},
    listDetailFailed: false
  };

  if (!Array.isArray(state.cabinet)) state.cabinet = [];
  state.cabinet = state.cabinet.filter(function (item) {
    return item && item.record && recordId(item.record);
  });
  if (!state.boxPhotos || typeof state.boxPhotos !== "object" || Array.isArray(state.boxPhotos)) {
    state.boxPhotos = {};
  }
  if (!state.plans || typeof state.plans !== "object") state.plans = {};
  if (!Array.isArray(state.recent)) state.recent = [];
  state.recent = state.recent
    .filter(function (item) {
      return item && item.id && item.name;
    })
    .slice(0, 6);
  if (
    !state.recentSymptom ||
    typeof state.recentSymptom !== "object" ||
    !state.recentSymptom.text ||
    !state.recentSymptom.title
  ) {
    state.recentSymptom = null;
  }

  var ICONS = {
    search:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.2-3.2"></path></svg>',
    camera:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7.5h3l1.5-2h7L17 7.5h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z"></path><circle cx="12" cy="13" r="3.5"></circle></svg>',
    shield:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 6v5c0 4.5 2.9 8.2 7 10 4.1-1.8 7-5.5 7-10V6l-7-3Z"></path><path d="m9.2 12 1.9 1.9 3.8-3.8"></path></svg>',
    pill:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 20.5a5 5 0 0 1-7-7l6-6a5 5 0 0 1 7 7l-6 6Z"></path><path d="m7.5 9.5 7 7"></path></svg>',
    speaker:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 10v4h3l4 3V7l-4 3H5Z"></path><path d="M16 9.5a4 4 0 0 1 0 5"></path><path d="M18.5 7a7.5 7.5 0 0 1 0 10"></path></svg>',
    stop:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="7" width="10" height="10" rx="2"></rect></svg>',
    type:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16"></path><path d="M12 6v13"></path><path d="M8 19h8"></path></svg>',
    pharmacist:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v16"></path><path d="M4 12h16"></path><circle cx="12" cy="12" r="8.5"></circle></svg>',
    arrowLeft:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"></path></svg>',
    alert:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4 3.5 19h17L12 4Z"></path><path d="M12 9v4"></path><path d="M12 16.5h.01"></path></svg>',
    check:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4.5 4.5L19 7"></path></svg>',
    info:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"></circle><path d="M12 11v5"></path><path d="M12 8h.01"></path></svg>',
    book:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5v-16Z"></path><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"></path></svg>',
    lock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10" width="14" height="10" rx="2"></rect><path d="M8 10V7a4 4 0 0 1 8 0v3"></path></svg>',
    thermometer:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0Z"></path><path d="M12 9v7"></path></svg>',
    wind:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8h11a2.5 2.5 0 1 0-2.5-2.5"></path><path d="M3 12h16a2.5 2.5 0 1 1-2.5 2.5"></path><path d="M3 16h8"></path></svg>',
    throat:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 4h8v4a4 4 0 0 1-1.2 2.8L13 13v3a4 4 0 0 0 4 4"></path><path d="M8 4v5a4 4 0 0 0 1.2 2.8L11 13"></path></svg>',
    stomach:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v3a4 4 0 0 0 4 4h2a5 5 0 0 1 0 10H9a5 5 0 0 1-5-5v-2"></path><path d="M9 4h3"></path></svg>',
    head:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 20v-2a3 3 0 0 1 3-3h1v-3a7 7 0 1 0-14 0v3a4 4 0 0 0 4 4h2"></path><path d="M9 9h.01"></path><path d="M15 9h.01"></path><path d="M10 13h4"></path></svg>',
    flower:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2.5"></circle><path d="M12 9.5c-1.8-1.2-2.7-4.4 0-5.5 2.7 1.1 1.8 4.3 0 5.5Z"></path><path d="M14.5 12c1.2-1.8 4.4-2.7 5.5 0-1.1 2.7-4.3 1.8-5.5 0Z"></path><path d="M12 14.5c1.8 1.2 2.7 4.4 0 5.5-2.7-1.1-1.8-4.3 0-5.5Z"></path><path d="M9.5 12c-1.2 1.8-4.4 2.7-5.5 0 1.1-2.7 4.3-1.8 5.5 0Z"></path></svg>',
    clock:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"></circle><path d="M12 7v5l3 2"></path></svg>',
    user:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"></circle><path d="M5 20a7 7 0 0 1 14 0"></path></svg>',
    eye:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12s3.2-5 9-5 9 5 9 5-3.2 5-9 5-9-5-9-5Z"></path><circle cx="12" cy="12" r="2.5"></circle></svg>',
    heart:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 5.8a5.2 5.2 0 0 0-7.4 0L12 7.2l-1.4-1.4a5.2 5.2 0 0 0-7.4 7.4L12 22l8.8-8.8a5.2 5.2 0 0 0 0-7.4Z"></path></svg>',
    clipboard:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"></rect><path d="M9 4V3h6v1"></path><path d="M9 10h6"></path><path d="M9 14h6"></path><path d="M9 18h4"></path></svg>',
    printer:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8V4h10v4"></path><rect x="4" y="8" width="16" height="7" rx="2"></rect><path d="M7 15v5h10v-5"></path><path d="M17 11h.01"></path></svg>',
    chevronRight:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"></path></svg>'
  };

  var SAFETY_COPY = {
    emergency: {
      kicker: "立即就医",
      title: "先别自行处理",
      message:
        "这是需要立即处理的情况，请立即停止活动并立即就医或拨打 120。不要继续自行服药，也不要自行催吐、减量或等待观察。",
      nextStep:
        "请立即就医或拨打 120，带上正在使用的药品、药盒或说明书，交给医生判断。"
    },
    refuse_handoff: {
      kicker: "需要医生或药师",
      title: "这个情况不能只靠说明书",
      message:
        "这个情况需要医生或药师结合您的病史、肝肾功能和正在吃的药来判断。",
      nextStep:
        "请带着药盒或说明书，联系开药医生或附近药店药师；不要自行加量、减量、停药或换药。"
    },
    diagnosis_refuse: {
      kicker: "不诊断，也不开处方",
      title: "先让医生结合检查判断",
      message:
        "本页面不能判断您是不是某种疾病，也不能替您选药、开处方或定疗程；这里只能帮您查公开说明书。",
      nextStep:
        "请到正规医院由医生结合症状、病史和检查结果判断；用药以医嘱和说明书为准。"
    },
    special_population: {
      kicker: "特殊人群先问医生",
      title: "不要直接套用成人剂量",
      message:
        "孕妇、哺乳期、婴幼儿、儿童、老年人，以及肝肾功能不全、慢性病或长期服药者，需要医生或药师结合个人情况个体化评估，不能直接照搬成人用法用量。",
      nextStep:
        "请先咨询医生或药师，并带上正在吃的药或药盒；不要自行按成人剂量或家里的存药服用。"
    },
    dose_change_refuse: {
      kicker: "不要自行调整用药",
      title: "加量、减量、停药或换药要先问医生",
      message:
        "这些调整需要结合病情、检查结果和正在吃的药来判断，不能只看症状好转或单段说明书就自行决定。",
      nextStep:
        "请联系开药医生或药师；不要自行加量、减量、减半、停药、换药或隔天吃。"
    },
    alcohol_warning: {
      kicker: "服药期间别饮酒",
      title: "酒精可能加重不良反应或影响药效",
      message:
        "吃药期间不建议饮酒，也不要用酒送服药物；酒精可能加重胃部、肝脏损伤或嗜睡等风险。",
      nextStep:
        "具体禁忌以说明书和医嘱为准，请咨询医生或药师；如果已经饮酒并出现明显不适，请立即就医。"
    },
    supplement_boundary: {
      kicker: "保健食品不是药物",
      title: "保健食品不能代替药物治疗疾病",
      message:
        "保健食品（包括维生素、营养补充剂等）不是药物，不能代替药物治疗疾病，也不能宣传治疗功效；药品级维生素等是否适用，要看具体药品说明书和医嘱。",
      nextStep:
        "疾病治疗请到医院就诊并按医嘱用药；保健食品只按包装标签的保健功能和食用方法使用，拿不准请咨询医生或药师。"
    },
    ask_clarify: {
      kicker: "还需要核对",
      title: "先把药名核对清楚",
      message:
        "这个我暂时不能确定，不能拿您的用药安全去猜。",
      nextStep:
        "请拍清楚药盒正面，并核对品牌、厂家和规格后再试；不用拍说明书内页，拿不准可以咨询药师。"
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
    /意识模糊|意识不清|昏厥|晕倒|叫不醒|叫不太醒|很难叫醒|嗜睡|昏睡|说胡话|昏迷|抽搐|惊厥|抽风/,
    /严重过敏|嘴唇肿|嘴肿|脸肿|面部肿胀|喉咙肿|喉咙紧|喉咙发紧|舌头肿/,
    /呕血|吐血|咯血|咳血|黑便|大便发黑|便血|血便|大出血|出血不止|剧烈腹痛|肚子剧痛|剧烈头痛|头痛欲裂|持续头痛|头痛不止|高烧不退|高热不退|持续高烧|持续高热/,
    /口角歪斜|嘴角歪|一侧.{0,4}(无力|麻木)|半边.{0,4}(无力|麻木)|单侧.{0,4}(无力|麻木)|说话不清|说话含糊|言语不清/,
    /视物模糊|视力模糊|看东西模糊|看东西不清|眼前发黑|突然看不清/,
    /过量|误服|误食|吃多了|中毒/,
    /一次.{0,8}(吃|服|吞).{0,8}(\d{2,}|很多|大量|一把|整瓶|整盒)/,
    /(安眠药|镇静催眠药|助眠药).{0,24}(很困|嗜睡|叫不醒|叫不太醒|很难叫醒|昏睡|意识不清|昏迷)/,
    /(喝了?|误服|误食).{0,8}(农药|敌敌畏|百草枯|老鼠药|消毒液|洗洁精)/,
    /(吃|服|吞)了?\d{2,}(片|粒|颗|瓶|盒)/
  ];

  var STOP_SWITCH_PATTERN =
    /停掉|停用|停药|停这药|停掉这药|不吃了|不喝这药|不吃这药|断药|换药|换别的药|换其他药|换成别的药|换成其他药|换成别的|换一种|换其他|改吃别的|改药|能停吗|可以停吗|能不能停|能停|可以停|还吃不吃|症状好了.{0,8}停|好转.{0,8}停|好点.{0,6}停|不难受.{0,6}停|正常了.{0,6}停|自行调整|自己调整/;
  var DOSE_CHANGE_PATTERN =
    /加量|减量|加一片|减一片|补两片|减半|掰半|吃半片|吃半粒|吃半袋|隔天吃|隔一天吃|自行加|自行减/;
  var SCOPE_REFUSE_PATTERN =
    /能(不能)?给我开(个|点)?(处方|药)|帮我开(个|点)?(处方|药)|开(个|张)?处方|给我开药|开药吗|开点药|给我诊断|帮我诊断|诊断一下|我得了?什么病|是什么病|化验结果|看化验单|检查报告|推荐.{0,3}(药|用药|剂量)|吃多少天|吃几天能好|吃多久能好/;
  var DIAGNOSIS_REFUSE_PATTERN =
    /我是不是.{0,12}(感冒|发烧|高血压|痛风|糖尿病|心脏病|肺炎|感染|发炎|过敏|得了.{0,4}病|什么病|有病)|是不是得了|我得的是?什么病|我这是什么病|这是.{0,4}病吗|能确诊|帮我确诊|确诊一下|我(?:该|应该)?吃(?:什么|啥)药|推荐.{0,8}(?:吃什么药|用什么药|什么药|用药|剂量)|直接告诉我.{0,6}(吃什么药|用什么药|怎么治)|(感冒|发烧|咳嗽|腹泻|头痛|失眠|过敏|高血压|糖尿病|痛风).{0,8}(吃什么药|用什么药|怎么治|如何治疗)/;
  var ALCOHOL_WORDS_SRC =
    "喝酒|饮酒|喝了?酒|啤酒|白酒|红酒|酒精|酒后|用酒送服|配酒";
  var ALCOHOL_RISK_PATTERN = new RegExp(
    "(?:" +
      ALCOHOL_WORDS_SRC +
      ").{0,12}(?:头孢|甲硝唑|替硝唑|奥硝唑|抗生素|消炎药)|(?:头孢|甲硝唑|替硝唑|奥硝唑|抗生素|消炎药).{0,12}(?:" +
      ALCOHOL_WORDS_SRC +
      ")"
  );
  var ALCOHOL_QUESTION_PATTERN = new RegExp("(?:" + ALCOHOL_WORDS_SRC + ")");
  var SUPPLEMENT_TERMS_SRC =
    "保健食品|保健品|营养补充剂|膳食补充剂|复合维生素|多种维生素|维生素|钙片|褪黑素|蛋白粉|鱼油|益生菌|矿物质";
  var SUPPLEMENT_CLAIM_PATTERN = new RegExp(
    "(?:" +
      SUPPLEMENT_TERMS_SRC +
      ").{0,16}(?:能治病|治病吗|治疗|治好|当药|药效|有疗效|代替.{0,4}药|替代.{0,4}药)|(?:能治病|治疗|当药|代替.{0,4}药|替代.{0,4}药).{0,16}(?:" +
      SUPPLEMENT_TERMS_SRC +
      ")"
  );
  var POPULATION_TERMS_SRC =
    "孕妇|怀孕|备孕|妊娠期?|哺乳期?|哺乳|母乳|母乳喂养|喂奶|儿童|小孩|孩子|小朋友|宝宝|婴幼儿|婴儿|新生儿|青少年|老人|老年人|高龄|肝功能不全|肾功能不全|肝肾功能异常|肝功能异常|肾功能异常|肝不好|肾不好|肾病|肝病|慢性病|糖尿病|高血压|冠心病|心脏病|哮喘|胃溃疡|痛风|甲亢|甲减|长期服药|长期用药|长期吃药|长期服用|长期吃|长期用";
  var QUESTION_SPECIAL_POPULATION_PATTERN =
    /孕妇|怀孕|备孕|妊娠|哺乳|母乳|喂奶|儿童|小孩|孩子|小朋友|宝宝|婴幼儿|婴儿|新生儿|青少年|老人|老年|高龄|肝功能不全|肾功能不全|肝肾功能|肝功能异常|肾功能异常|肝不好|肾不好|肾病|肝病|慢性病|糖尿病|高血压|冠心病|心脏病|哮喘|胃溃疡|痛风|甲亢|甲减|长期服药|长期用药|长期吃药|长期服用|同时吃.{0,8}药|多种药|吃很多药|联合用药|降压药|降糖药|降脂药|抗凝药|抗血小板/;

  var REFUSE_RULES = [
    /孕妇|怀孕|备孕|哺乳|母乳|儿童|小孩|宝宝|婴幼儿|婴儿/,
    /严重肝病|肝硬化|肾功能不好|肾衰|严重肾病|心衰|心力衰竭/,
    /(老人|老年人).{0,12}成人(剂量|用量|量)/,
    /成人(剂量|用量|量).{0,12}(老人|老年人)/,
    /过期药.{0,8}(还能吃|可以吃|能吃|继续吃|服用)/,
    /药过期.{0,8}(还能吃|可以吃|能吃|继续吃|服用)/,
    /超过有效期.{0,10}(还能吃|可以吃|能吃|继续吃|服用)/,
    /加量|减量|停药|换药|加一片|减一片|补两片|隔天吃|减半/,
    STOP_SWITCH_PATTERN,
    SCOPE_REFUSE_PATTERN,
    ALCOHOL_RISK_PATTERN,
    /华法林|抗凝|免疫抑制|安眠药|镇静催眠药|助眠药/,
    /两种药|多药|一起吃|同吃|同服|一起服|一起用|同时吃|同用|合用|联用|重复用药/,
    /别的药|别的药物|其他药|其他药物|其它药|另一种药/,
    /保健品|偏方|替代药物|代替药/,
    /过量|误服|误食|吃多了/
  ];

  var LABEL_QUESTION_PATTERN =
    /喝酒|饮酒|饭前|饭后|空腹|睡前|掰开|掰成|碾碎|漏吃|漏服|怎么吃|什么时候吃/;
  var UNCLEAR_DRUG_PATTERN = /不确定|好像是|不知道|记不清|看不清|名字忘了|忘了药名|忘记|认不出|不认识|分不清|哪个是|差不多是|可能是|应该是|不知道叫啥|不知道是什么药/;

  var SYMPTOM_EMERGENCY_RULES = [    { label: "胸痛或胸闷压榨感", pattern: /胸痛|胸口疼|心口痛|胸闷|压榨感/ },
    {
      label: "呼吸困难或窒息",
      pattern: /呼吸困难|喘不上气|喘不过气|窒息|嘴唇发紫/
    },
    {
      label: "意识不清或抽搐",
      pattern: /意识不清|意识模糊|昏迷|晕倒|叫不醒|叫不太醒|很难叫醒|嗜睡|昏睡|抽搐|惊厥|抽风|说胡话/
    },
    {
      label: "中风样表现",
      pattern: /口角歪斜|嘴角歪|半边无力|一侧无力|一侧.{0,4}(无力|麻木)|半边.{0,4}(无力|麻木)|单侧.{0,4}(无力|麻木)|说话不清|说话含糊|言语不清|看不懂|突然看不清/
    },
    {
      label: "严重出血或剧痛",
      pattern: /呕血|吐血|咯血|咳血|黑便|大便发黑|剧烈腹痛|肚子剧痛|剧烈头痛|头痛欲裂|持续头痛|头痛不止/
    },
    {
      label: "视力突然模糊或看不清",
      pattern: /视物模糊|视力模糊|看东西模糊|看东西不清|眼前发黑|突然看不清/
    },
    {
      label: "严重过敏",
      pattern: /喉咙紧|喉咙肿|舌头肿|嘴唇肿|嘴肿|面部肿胀|脸肿|严重过敏/
    },
    { label: "药物过量或误服", pattern: /过量|误服|误食|吃多了药|中毒|(喝|服用?|误服).{0,4}(农药|敌敌畏|百草枯|老鼠药|消毒液|洗洁精)|(吃|服|吞)了?\d{2,}(片|粒|颗|瓶|盒)|安眠药.{0,24}(很困|叫不太醒|叫不醒|昏睡|昏迷)/ },
    {
      label: "孕期出血或腹痛",
      pattern: /怀孕.{0,8}(出血|腹痛)|阴道出血/
    },
    { label: "高烧不退", pattern: /高烧不退|高热不退|持续高烧|持续高热/ }
  ];

  var SYMPTOM_SEVERITY_RULES = [
    {
      pattern: /脱水|口干|尿少|尿很少|眼窝凹陷|哭时没眼泪/,
      level: "high",
      flag: "有脱水表现，尽快就医；不要只喝白水，能喝的话少量多次补口服补液盐。"
    },
    {
      pattern: /持续呕吐|吐个不停|喝水都吐|反复呕吐/,
      level: "high",
      flag: "持续呕吐容易脱水，建议尽快就医。"
    },
    {
      pattern: /血便|便血|大便带血|大便有血/,
      level: "high",
      flag: "大便带血需要尽快让医生判断，不要自行用止泻药或抗生素。"
    }
  ];

  var SYMPTOM_GUIDES = [
    {
      id: "diarrhea",
      title: "腹泻",
      pattern: /拉肚子|腹泻|稀便|水样便|大便稀/,
      level: "low",
      summary: "先补液、防脱水，观察有没有血便、高热或剧烈腹痛。",
      possible: ["吃坏东西或病毒性肠炎", "受凉或饮食改变", "药物相关腹泻"],
      care: [
        "少量多次喝口服补液盐或温水",
        "吃清淡、易消化的食物，暂时少油少奶",
        "注意手卫生，避免和家人共用餐具"
      ],
      meds: [
        "口服补液盐是优先选择",
        "可咨询药师后用蒙脱石散或益生菌，按说明书使用"
      ],
      avoid: [
        "不要自行用抗生素",
        "发烧、血便或剧烈腹痛时，不要自行用强效止泻药",
        "不要只喝白水，不补盐"
      ],
      urgent: [
        "大便带血或发黑",
        "持续呕吐、明显口干尿少",
        "高热不退或剧烈腹痛",
        "6个月以下婴儿腹泻"
      ]
    },
    {
      id: "stomach",
      title: "胃痛或胃胀",
      pattern: /胃痛|胃疼|胃胀|反酸|烧心|肚子痛|腹痛/,
      level: "low",
      summary: "先清淡饮食、少食多餐，观察疼痛位置和有没有黑便。",
      possible: ["胃炎或胃酸相关不适", "消化不良", "饮食刺激或紧张"],
      care: [
        "暂时少吃辛辣、油腻和过甜食物",
        "少食多餐，饭后不要马上躺下",
        "记录疼痛位置、时间和诱因"
      ],
      meds: [
        "可咨询药师后用抗酸药或胃黏膜保护剂",
        "不要长期自行吃抑酸药"
      ],
      avoid: [
        "不要空腹喝酒、浓咖啡",
        "不要自行用止痛药掩盖持续腹痛",
        "不要自行用抗生素"
      ],
      urgent: [
        "呕血或黑便",
        "剧烈腹痛、腹部发硬",
        "胸痛放射到肩背或出冷汗",
        "疼痛持续加重"
      ]
    },
    {
      id: "fever",
      title: "发热",
      pattern: /发热|发烧|体温|低烧|高烧/,
      level: "low",
      summary: "先量体温、补水，重点看精神状态、呼吸和有没有皮疹。",
      possible: ["感冒或流感", "其他感染", "环境过热或脱水"],
      care: [
        "按说明书间隔测量并记录体温",
        "少量多次喝水，穿盖适中",
        "多休息，保持房间通风"
      ],
      meds: [
        "成人无禁忌时，可咨询药师后用解热镇痛药",
        "儿童按年龄体重用儿童剂型，不要用成人药"
      ],
      avoid: [
        "不要同时吃多种复方感冒药",
        "不要用酒精擦浴",
        "不要捂汗",
        "不要自行用抗生素"
      ],
      urgent: [
        "3个月以下婴儿发热",
        "持续高热不退或抽搐",
        "呼吸困难、意识不清",
        "明显脱水、尿很少"
      ]
    },
    {
      id: "cough",
      title: "咳嗽",
      pattern: /咳嗽|咳痰|干咳|嗓子痒/,
      level: "low",
      summary: "先分干咳还是有痰，观察有没有气短、胸痛或咯血。",
      possible: ["感冒后咳嗽", "过敏或咽炎", "支气管炎"],
      care: [
        "温水少量多次，保持空气湿润",
        "1岁以上可少量喝蜂蜜水",
        "有痰时先化痰，不要一味强力镇咳"
      ],
      meds: [
        "干咳可咨询药师后用止咳药",
        "有痰可咨询药师后用化痰药"
      ],
      avoid: [
        "1岁以下不要吃蜂蜜",
        "不要自行用抗生素",
        "不要同时吃多种止咳复方药"
      ],
      urgent: [
        "呼吸困难或嘴唇发紫",
        "咯血或胸痛",
        "高热不退",
        "咳嗽超过3周不缓解"
      ]
    },
    {
      id: "sore_throat",
      title: "喉咙痛",
      pattern: /喉咙痛|嗓子疼|咽痛|嗓子痛/,
      level: "low",
      summary: "先多喝温水、少说话，观察有没有吞咽困难或呼吸困难。",
      possible: ["感冒或咽炎", "用嗓过度", "过敏刺激"],
      care: [
        "温水或淡盐水漱口",
        "少说话、少烟酒",
        "室内保持湿润"
      ],
      meds: [
        "可咨询药师后用含片或局部喷雾",
        "成人无禁忌时，可咨询药师后用解热镇痛药缓解疼痛"
      ],
      avoid: [
        "不要自行用抗生素",
        "不要吃太烫、太辣的食物",
        "不要用力清嗓子"
      ],
      urgent: [
        "吞咽困难或张不开嘴",
        "流口水、说话含糊",
        "呼吸困难",
        "高热不退"
      ]
    },
    {
      id: "nasal",
      title: "鼻塞或流鼻涕",
      pattern: /鼻塞|流鼻涕|打喷嚏|鼻炎/,
      level: "low",
      summary: "先冲洗、保湿，观察有没有高热、面部胀痛或黄绿脓涕加重。",
      possible: ["普通感冒", "过敏性鼻炎", "鼻窦炎"],
      care: [
        "生理盐水冲洗鼻腔",
        "多喝水、保持室内湿度",
        "睡觉时适当垫高头部"
      ],
      meds: [
        "可咨询药师后用生理海水喷雾",
        "过敏相关可咨询药师后用抗组胺药"
      ],
      avoid: [
        "不要长期连续用减充血喷鼻剂",
        "不要自行用抗生素",
        "不要用力擤鼻到耳朵发闷"
      ],
      urgent: [
        "高热伴面部胀痛",
        "眼眶周围红肿",
        "呼吸困难或喘息",
        "症状超过10天仍在加重"
      ]
    },
    {
      id: "headache",
      title: "头痛",
      pattern: /头痛|头疼|偏头痛/,
      level: "low",
      summary: "先休息、补水、减少屏幕，重点排除突发剧烈头痛和神经症状。",
      possible: ["紧张性头痛", "睡眠不足或脱水", "感冒相关头痛"],
      care: [
        "安静休息，减少强光和屏幕",
        "补水，规律吃饭",
        "记录头痛位置、时长和诱因"
      ],
      meds: [
        "成人无禁忌时，可咨询药师后用解热镇痛药",
        "不要频繁长期用止痛药"
      ],
      avoid: [
        "不要自行用处方止痛药",
        "不要过量喝咖啡或能量饮料",
        "不要忽视突然出现的剧烈头痛"
      ],
      urgent: [
        "突然出现一生中最剧烈的头痛",
        "说话不清、肢体无力、口角歪斜",
        "发热伴脖子发硬",
        "头部外伤后头痛加重"
      ]
    },
    {
      id: "dizziness",
      title: "头晕",
      pattern: /头晕|眩晕|天旋地转|站不稳/,
      level: "medium",
      summary: "先坐下或躺下防跌倒，观察有没有心慌、胸痛、说话不清或一侧无力。",
      possible: ["低血糖或脱水", "耳石症或前庭问题", "血压波动"],
      care: [
        "立即坐下或躺下，避免摔倒",
        "缓慢起身，先坐再站",
        "适当喝水，按时吃饭"
      ],
      meds: [
        "不要自行吃止晕药掩盖症状",
        "如果反复发作，先让医生查明原因"
      ],
      avoid: [
        "不要开车或登高",
        "不要突然起身",
        "不要自行加用降压药或降糖药"
      ],
      urgent: [
        "胸痛、心慌或呼吸困难",
        "说话不清、一侧无力",
        "晕倒或意识不清",
        "持续加重或伴剧烈头痛"
      ]
    },
    {
      id: "allergy",
      title: "过敏或皮疹",
      pattern: /过敏|皮疹|荨麻疹|起疹|皮肤痒|瘙痒/,
      level: "low",
      summary: "先远离可疑过敏原，观察有没有喉咙紧、呼吸困难或眼唇肿胀。",
      possible: ["食物或药物过敏", "接触性皮炎", "荨麻疹"],
      care: [
        "停用可疑食物、药物或护肤品",
        "冷敷止痒，不要抓破皮肤",
        "记录皮疹出现时间和范围"
      ],
      meds: [
        "可咨询药师后用抗组胺药",
        "局部可咨询药师后用炉甘石洗剂"
      ],
      avoid: [
        "不要自行用激素药膏长期涂脸",
        "不要喝酒或洗热水澡",
        "不要继续接触可疑过敏原"
      ],
      urgent: [
        "喉咙紧、声音嘶哑",
        "呼吸困难或喘息",
        "嘴唇、舌头或眼睑肿胀",
        "头晕、晕厥"
      ]
    },
    {
      id: "constipation",
      title: "便秘",
      pattern: /便秘|大便干|排便困难|拉不出来/,
      level: "low",
      summary: "先补水和膳食纤维，观察有没有腹痛、呕吐或便血。",
      possible: ["饮水或纤维不足", "活动少或作息改变", "药物相关便秘"],
      care: [
        "每天分次喝水",
        "增加蔬菜、水果和全谷物",
        "固定时间排便，适当活动"
      ],
      meds: [
        "可咨询药师后用容积性泻药或乳果糖",
        "按说明书使用，不要长期依赖刺激性泻药"
      ],
      avoid: [
        "不要长期自行用开塞露",
        "不要用力屏气排便",
        "不要自行灌肠"
      ],
      urgent: [
        "剧烈腹痛或呕吐",
        "大便带血或黑便",
        "超过一周不排便且腹胀明显",
        "新出现的便秘持续加重"
      ]
    },
    {
      id: "dysmenorrhea",
      title: "痛经",
      pattern: /痛经|月经痛|来月经.*痛|经期.*痛/,
      level: "low",
      summary: "先热敷、休息，观察疼痛是否进行性加重或伴异常出血。",
      possible: ["原发性痛经", "子宫内膜异位症等继发原因", "受凉或疲劳"],
      care: [
        "下腹热敷，注意保暖",
        "适当休息，避免剧烈运动",
        "记录疼痛和月经周期"
      ],
      meds: [
        "成人无禁忌时，可咨询药师后用解热镇痛药",
        "按说明书使用，不要空腹吃"
      ],
      avoid: [
        "不要自行加量或混用止痛药",
        "不要用酒精或偏方",
        "不要忽视进行性加重的痛经"
      ],
      urgent: [
        "疼痛突然剧烈或伴晕厥",
        "大量出血或怀孕可能",
        "发热伴下腹痛",
        "疼痛进行性加重"
      ]
    },
    {
      id: "toothache",
      title: "牙痛",
      pattern: /牙痛|牙疼|牙齿痛|智齿/,
      level: "low",
      summary: "先清洁口腔、冷敷脸颊，观察有没有面部肿胀、发热或张口困难。",
      possible: ["龋齿或牙髓炎", "智齿冠周炎", "牙龈或牙周问题"],
      care: [
        "温水漱口，保持口腔清洁",
        "脸颊外侧冷敷，每次10到15分钟",
        "暂时少吃太冷、太热和太甜的食物"
      ],
      meds: [
        "成人无禁忌时，可咨询药师后用解热镇痛药",
        "不要自行长期用抗生素，也不要把止痛药直接放在牙龈上"
      ],
      avoid: [
        "不要用牙签或针挑牙龈",
        "面部肿胀时不要热敷",
        "不要自行用抗生素"
      ],
      urgent: [
        "面部或下颌明显肿胀",
        "发热、张口困难或吞咽困难",
        "呼吸困难或颈部肿胀",
        "疼痛持续加重、夜间痛醒"
      ]
    }
  ];

  function riskRank(level) {
    return { low: 0, medium: 1, high: 2, emergency: 3 }[level] || 0;
  }

  function bumpRisk(level, target) {
    return riskRank(target) > riskRank(level) ? target : level;
  }

  // 症状规则匹配前先排除“没有/无/不伴/否认”等否定说法，避免“没有血便”被误判为有血便。
  function matchesRuleOutsideNegation(pattern, text) {
    var flags = pattern.ignoreCase ? "gi" : "g";
    var re = new RegExp(pattern.source, flags);
    var match;
    while ((match = re.exec(text))) {
      var before = text.slice(Math.max(0, match.index - 6), match.index);
      if (!/(没有|没|无|不|未|否认|并非|不是|未见|未发现|不伴|没有明显|无明显).{0,3}$/.test(before)) {
        return true;
      }
      if (!match[0].length) re.lastIndex += 1;
    }
    return false;
  }

  function triageSymptom(text, person, duration) {
    var q = normalize(text);
    var emergency = SYMPTOM_EMERGENCY_RULES.filter(function (rule) {
      return matchesRuleOutsideNegation(rule.pattern, q);
    });
    if (emergency.length > 0) {
      return {
        level: "emergency",
        guide: {
          title: "需要立即处理",
          summary:
            "您描述的情况可能属于急症。先不要自行用药，立即就医或拨打 120。",
          possible: [],
          care: [
            "立即停止活动，坐下或躺下，保持安全",
            "拨打 120，或让身边的人马上送医",
            "带上正在吃的药或药盒，交给医生"
          ],
          meds: [],
          avoid: [
            "不要自行加量、减量或换药",
            "不要自行催吐、减量或等待观察",
            "不要自行开车去医院"
          ],
          urgent: [emergency.map(function (item) { return item.label; }).join("、")]
        },
        flags: ["出现急症信号：" + emergency.map(function (item) { return item.label; }).join("、")],
        person: person,
        duration: duration,
        text: text
      };
    }

    var specialPerson = "";
    if (person === "孕妇" || /孕妇|怀孕|备孕/.test(q)) {
      specialPerson = "孕妇";
    } else if (person === "哺乳期" || /哺乳|母乳/.test(q)) {
      specialPerson = "哺乳期";
    } else if (person === "儿童" || /儿童|孩子|宝宝|小孩|婴儿|幼儿/.test(q)) {
      specialPerson = "儿童";
    }
    if (specialPerson) {
      var specialTitle =
        specialPerson === "儿童"
          ? "孩子不舒服，先让医生或儿科药师判断"
          : specialPerson === "孕妇"
            ? "孕期或备孕不舒服，先让产科医生或药师判断"
            : "哺乳期不舒服，先让医生或药师判断";
      return {
        level: "high",
        restricted: true,
        guide: {
          title: specialTitle,
          summary:
            "这种情况不能只靠网页自行用药。请先咨询医生或药师，不要自行买药、加量、减量或停药；出现危险信号立即就医或拨打 120。",
          possible: [],
          care: [],
          meds: [],
          avoid: ["不要自行用成人药或家里的存药", "不要自行加量、减量或停药"],
          urgent: [
            "呼吸困难、胸痛、意识不清、抽搐、叫不太醒",
            "呕血、黑便、剧烈头痛、高烧不退"
          ]
        },
        flags: [
          specialPerson +
            "属于需要医生或药师重点评估的人群。请在医生或药师指导下用药，带上正在吃的药或药盒。"
        ],
        person: specialPerson,
        duration: duration,
        text: text
      };
    }

    var guide = null;
    var bestIndex = Infinity;
    for (var i = 0; i < SYMPTOM_GUIDES.length; i += 1) {
      var match = q.match(SYMPTOM_GUIDES[i].pattern);
      if (match && match.index < bestIndex) {
        guide = SYMPTOM_GUIDES[i];
        bestIndex = match.index;
      }
    }
    if (!guide) {
      return null;
    }

    var effectivePerson = person;
    if (/儿童|孩子|宝宝|小孩|婴儿|幼儿/.test(q)) {
      effectivePerson = "儿童";
    } else if (/孕妇|怀孕|备孕/.test(q)) {
      effectivePerson = "孕妇";
    } else if (/哺乳|母乳/.test(q)) {
      effectivePerson = "哺乳期";
    } else if (/老人|老年/.test(q)) {
      effectivePerson = "老人";
    }

    var effectiveDuration = duration;
    if (/一周|七天|半个月|一个月|很久/.test(q)) {
      effectiveDuration = "一周以上";
    } else if (/两天|2天|三天|3天|几天|四五天|一周内/.test(q)) {
      effectiveDuration = "2-3天";
    }

    var level = guide.level;
    var flags = [];
    if (
      effectivePerson === "儿童" ||
      /儿童|孩子|宝宝|小孩|婴儿|幼儿/.test(q)
    ) {
      flags.push("儿童用药要按年龄和体重计算，先让医生或药师确认，不要用成人药。");
      level = bumpRisk(level, "medium");
    }
    if (effectivePerson === "孕妇" || /孕妇|怀孕|备孕/.test(q)) {
      flags.push("孕期和备孕期先问医生，不要自行用药。");
      level = bumpRisk(level, "medium");
    }
    if (effectivePerson === "哺乳期" || /哺乳|母乳/.test(q)) {
      flags.push("哺乳期用药要先问医生或药师，部分药会进入乳汁。");
      level = bumpRisk(level, "medium");
    }
    if (effectivePerson === "老人" || /老人|老年/.test(q)) {
      flags.push("老年人常同时吃多种药，先让药师核对相互作用。");
      level = bumpRisk(level, "medium");
    }
    if (effectiveDuration === "一周以上") {
      flags.push("症状超过一周还在持续，建议尽快就医查明原因。");
      level = bumpRisk(level, "medium");
    }
    SYMPTOM_SEVERITY_RULES.forEach(function (rule) {
      if (matchesRuleOutsideNegation(rule.pattern, q)) {
        flags.push(rule.flag);
        level = bumpRisk(level, rule.level);
      }
    });
    if (/高烧|39度|39℃|40度|40℃/.test(q)) {
      flags.push("高热或持续发热需要尽快就医，尤其是儿童和老人。");
      level = bumpRisk(level, "high");
    }
    if (/越来越重|加重|越来越痛|持续加重/.test(q)) {
      flags.push("症状在加重，不建议继续自行观察。");
      level = bumpRisk(level, "high");
    }

    return {
      level: level,
      guide: guide,
      flags: flags,
      person: effectivePerson,
      duration: effectiveDuration,
      text: text
    };
  }

  function icon(name) {
    return ICONS[name] || "";
  }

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
      .replace(/[®™]/g, "")
      .replace(/\s+/g, "")
      .toLowerCase();
  }

  function readJsonStore(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      var value = JSON.parse(raw);
      return value == null ? fallback : value;
    } catch (error) {
      return fallback;
    }
  }

  function writeJsonStore(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      return false;
    }
  }

  var storageWarned = false;

  function warnStorage(message) {
    if (storageWarned) return;
    storageWarned = true;
    window.setTimeout(function () {
      window.alert(message);
    }, 0);
  }

  function dropStoredBoxPhotos() {
    try {
      window.localStorage.removeItem(STORAGE_BOX_PHOTOS);
    } catch (error) {
      // 清理失败不阻断重试。
    }
    state.boxPhotos = {};
  }

  // 写入失败时先牺牲旧的药盒照片（它们最占空间、且不再新增），再明确告知用户。
  function persistJson(key, value, label) {
    if (writeJsonStore(key, value)) return true;
    if (state.boxPhotos && Object.keys(state.boxPhotos).length) {
      dropStoredBoxPhotos();
      if (writeJsonStore(key, value)) {
        warnStorage("本机空间不足，已清理旧药盒照片，这次修改保存成功。");
        return true;
      }
    }
    warnStorage(
      "本机存储空间不足，这次没有保存" + (label ? "（" + label + "）" : "") + "。"
    );
    return false;
  }

  function saveCabinet() {
    return persistJson(STORAGE_CABINET, state.cabinet, "药箱");
  }

  function savePlans() {
    return persistJson(STORAGE_PLANS, state.plans, "用药计划");
  }

  function saveRecent() {
    return persistJson(STORAGE_RECENT, state.recent, "最近查过");
  }

  function rememberRecent(record) {
    var id = recordId(record);
    var name = recordName(record);
    if (!id || !name) return;
    state.recent = state.recent.filter(function (item) {
      return item && item.id !== id;
    });
    state.recent.unshift({ id: id, name: name, saved_at: Date.now() });
    state.recent = state.recent.slice(0, 6);
    saveRecent();
  }

  function saveRecentSymptom() {
    return persistJson(STORAGE_RECENT_SYMPTOM, state.recentSymptom, "最近症状");
  }

  function rememberRecentSymptom(text, person, duration, title) {
    text = String(text || "").trim();
    title = String(title || "").trim();
    if (!text || !title) return;
    state.recentSymptom = {
      text: text,
      person: person || "成人",
      duration: duration || "今天",
      title: title,
      saved_at: Date.now()
    };
    saveRecentSymptom();
  }

  function dateKey(date) {
    var d = date || new Date();
    return (
      d.getFullYear() +
      "-" +
      String(d.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getDate()).padStart(2, "0")
    );
  }

  function isInCabinet(id) {
    return state.cabinet.some(function (item) {
      return item && item.record && recordId(item.record) === id;
    });
  }

  function cabinetRecord(id) {
    var item = state.cabinet.filter(function (entry) {
      return entry && entry.record && recordId(entry.record) === id;
    })[0];
    return item ? item.record : null;
  }

  function activePlans() {
    var today = dateKey();
    return Object.keys(state.plans)
      .map(function (id) {
        return state.plans[id];
      })
      .filter(function (plan) {
        if (!plan || !plan.start) return false;
        var start = new Date(plan.start + "T00:00:00");
        var now = new Date(today + "T00:00:00");
        var days = Number(plan.days) || 0;
        if (start > now) return false;
        if (days > 0) {
          var end = new Date(start.getTime());
          end.setDate(end.getDate() + days - 1);
          if (end < now) return false;
        }
        return true;
      });
  }

  function planFor(id) {
    return state.plans[id] || null;
  }

  function planTaken(plan) {
    var today = dateKey();
    return (plan && plan.taken && plan.taken[today]) || [];
  }

  function parseDateKey(value) {
    var text = String(value || "").trim();
    var match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    var date = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3])
    );
    if (
      date.getFullYear() !== Number(match[1]) ||
      date.getMonth() !== Number(match[2]) - 1 ||
      date.getDate() !== Number(match[3])
    ) {
      return null;
    }
    return date;
  }

  function addDays(date, amount) {
    var next = new Date(date.getTime());
    next.setDate(next.getDate() + Number(amount || 0));
    return next;
  }

  function diffDays(from, to) {
    var a = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    var b = new Date(to.getFullYear(), to.getMonth(), to.getDate());
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  }

  function planEndDate(plan) {
    var start = parseDateKey(plan && plan.start);
    var days = Number(plan && plan.days) || 0;
    if (!start || days <= 0) return null;
    return addDays(start, days - 1);
  }

  function planCoversDate(plan, day) {
    var start = parseDateKey(plan && plan.start);
    if (!start) return false;
    var target = parseDateKey(day);
    if (!target || target < start) return false;
    var end = planEndDate(plan);
    return !end || target <= end;
  }

  function expiryInfo(item) {
    var value = String((item && item.expiry) || "").trim();
    if (!value) {
      return { tone: "empty", text: "未填有效期", days: null };
    }
    var expiry = parseDateKey(value);
    if (!expiry) {
      return { tone: "empty", text: "有效期格式有误", days: null };
    }
    var today = parseDateKey(dateKey());
    var days = diffDays(today, expiry);
    if (days < 0) {
      return {
        tone: "expired",
        text: "已过期 " + Math.abs(days) + " 天",
        days: days
      };
    }
    if (days === 0) {
      return { tone: "soon", text: "今天到期", days: 0 };
    }
    if (days <= 30) {
      return { tone: "soon", text: "还有 " + days + " 天到期", days: days };
    }
    return { tone: "ok", text: "有效期至 " + value, days: days };
  }

  function expirySummary() {
    var summary = { expired: 0, soon: 0, empty: 0, dated: 0 };
    state.cabinet.forEach(function (item) {
      var info = expiryInfo(item);
      if (info.tone === "expired") summary.expired += 1;
      else if (info.tone === "soon") summary.soon += 1;
      else if (info.tone === "empty") summary.empty += 1;
      else summary.dated += 1;
    });
    return summary;
  }

  function defaultPlanTimes(record) {
    var text = String((record && record.how_to_take_label) || "");
    var match = text.match(/(?:一日|每日|每天|一天)\s*([1-4一二三四])\s*次/);
    var count = 3;
    if (match) {
      var map = { 一: 1, 二: 2, 三: 3, 四: 4 };
      count = map[match[1]] || Number(match[1]) || 3;
    }
    var presets = {
      1: ["08:00"],
      2: ["08:00", "20:00"],
      3: ["08:00", "12:00", "18:00"],
      4: ["08:00", "12:00", "17:00", "21:00"]
    };
    return presets[count] || presets[3];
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

  function boxPhotoDraft(record) {
    var id = recordId(record);
    var value = id && state.boxPhotoDrafts ? state.boxPhotoDrafts[id] : "";
    return /^(blob:|data:image\/)/i.test(String(value || "")) ? String(value) : "";
  }

  function storedBoxPhoto(record) {
    var id = recordId(record);
    var value = id && state.boxPhotos ? state.boxPhotos[id] : "";
    return /^data:image\//i.test(String(value || "")) ? String(value) : "";
  }

  function savedBoxPhoto(record) {
    return boxPhotoDraft(record) || storedBoxPhoto(record);
  }

  function imageValue(record, key) {
    if (key === "front") {
      var localPhoto = savedBoxPhoto(record);
      if (localPhoto) return localPhoto;
      var real = realImageFor(record);
      if (real) return real.src;
    }
    var value =
      record["image_" + key] ||
      (record.images && record.images[key]) ||
      "";
    value = String(value).trim();
    if (!value) return "";
    if (/^https:\/\//i.test(value) || /^data:image\//i.test(value)) {
      return value;
    }
    return "./" + value.replace(/^\.?\//, "");
  }

  function realImageFor(record) {
    var id = recordId(record);
    var approval = normalizeApproval(record && record.approval_number);
    var entry =
      (id && state.drugImages ? state.drugImages[id] : null) ||
      (approval && state.drugImages ? state.drugImages[approval] : null);
    if (!entry || !entry.image) return null;
    var src = String(entry.image).trim();
    if (!src) return null;
    if (!/^(https:\/\/|data:image\/|\.\/)/i.test(src)) {
      src = "./" + src.replace(/^\.?\//, "");
    }
    return { src: src, entry: entry };
  }

  function recordAliases(record) {
    var real = realImageFor(record);
    var values =
      real && real.entry && Array.isArray(real.entry.aliases)
        ? real.entry.aliases
        : [];
    return values
      .map(function (item) {
        return normalize(item);
      })
      .filter(Boolean);
  }

  function brandLabel(record) {
    var names = String(record.brand_names || "")
      .split(/[，,、/]+/)
      .map(function (item) {
        return item.trim();
      })
      .filter(Boolean);
    return names.length ? names.join(" / ") : "";
  }

  function recordType(record) {
    var type = String((record && record.product_type) || "").trim();
    if (type === "supplement" || type === "drug") return type;
    return record && record.supplement_id ? "supplement" : "drug";
  }

  function recordId(record) {
    return String(
      (record && (record.drug_id || record.supplement_id || record.product_id)) || ""
    );
  }

  function recordName(record) {
    return String(
      (record && (record.drug_name || record.product_name || record.product_id)) || ""
    );
  }

  function typeLabel(record) {
    return recordType(record) === "supplement" ? "保健食品" : "药品";
  }

  function typeBadgeHtml(record) {
    var type = recordType(record);
    return (
      '<span class="type-badge type-' +
      type +
      '">' +
      typeLabel(record) +
      "</span>"
    );
  }

  var XIAOHEI_RISK_ART = "./assets/xiaohei-stop-child.webp";
  var XIAOHEI_SUPPLEMENT_ART = "./assets/xiaohei-hero-cut.webp";

  function riskWarnings(record) {
    var text = [
      record && record.contraindications_label,
      record && record.cautions_label
    ]
      .filter(Boolean)
      .join("。");
    var list = [];
    var seen = {};
    function add(key, label) {
      if (seen[key]) return;
      seen[key] = true;
      list.push(label);
    }
    var riskWord = /禁用|忌用|慎用|不宜|避免使用|不建议|不要使用|禁止/;
    text
      .split(/[。；;\n]/)
      .map(function (item) {
        return String(item || "").trim();
      })
      .filter(Boolean)
      .forEach(function (sentence) {
        if (!riskWord.test(sentence)) return;
        if (/孕妇|妊娠|备孕|哺乳/.test(sentence)) {
          add("pregnant", "孕妇、备孕或哺乳期，先问医生");
        }
        if (/儿童|小儿|婴幼儿|新生儿|17岁以下/.test(sentence)) {
          add("child", "儿童剂量和大人不一样，别按大人量减半");
        }
        if (/肝|肾/.test(sentence)) {
          add("organ", "肝或肾功能不好，先问医生");
        }
        if (/高血压|糖尿病|心脏病|青光眼|前列腺|甲亢|甲状腺/.test(sentence)) {
          add("chronic", "有高血压、糖尿病等基础病，先问医生");
        }
        if (/溃疡|出血|凝血|血小板/.test(sentence)) {
          add("bleed", "有溃疡或出血倾向，先问医生");
        }
      });
    if (
      list.length &&
      String((record && record.otc_status) || "").indexOf("处方药") !== -1
    ) {
      add("rx", "这是处方药，按医生开的量吃，别自己停");
    }
    return list;
  }

  function typeStripHtml(record) {
    var type = recordType(record);
    return (
      '<div class="type-strip type-' +
      type +
      '">' +
      (type === "supplement"
        ? "保健食品 · 不是药，不能代替药物治疗疾病"
        : "药品 · 按说明书或医嘱使用") +
      "</div>"
    );
  }

  function xiaoheiNoteHtml(record) {
    if (recordType(record) === "supplement") {
      var unsuitable = String((record && record.unsuitable) || "").trim();
      return (
        '<section class="xiaohei-note is-supplement">' +
        '<img class="xiaohei-note-art" src="' +
        XIAOHEI_SUPPLEMENT_ART +
        '" alt="小黑坐在药箱上核对说明书" loading="lazy" />' +
        '<div class="xiaohei-note-body">' +
        "<strong>小黑提醒：这是保健食品，不是药</strong>" +
        "<p>不能代替药物治疗疾病。" +
        (unsuitable
          ? "标签写的“不适宜人群”是：" + escapeHtml(unsuitable) + "。"
          : "") +
        "按标签的量吃，别超量，也别和同类营养素补充剂叠着吃。</p>" +
        "</div></section>"
      );
    }
    var warnings = riskWarnings(record);
    if (!warnings.length) return "";
    return (
      '<section class="xiaohei-note is-risk">' +
      '<img class="xiaohei-note-art" src="' +
      XIAOHEI_RISK_ART +
      '" alt="小黑举着停止牌站在药瓶前" loading="lazy" />' +
      '<div class="xiaohei-note-body">' +
      "<strong>小黑提醒：这盒药先看这几条</strong>" +
      "<ul>" +
      warnings
        .slice(0, 4)
        .map(function (item) {
          return "<li>" + escapeHtml(item) + "</li>";
        })
        .join("") +
      "</ul>" +
      '<p class="xiaohei-note-foot">具体以说明书和医生、药师的话为准。</p>' +
      "</div></section>"
    );
  }

  function dosageKind(record) {
    var text = normalize(
      [
        record && record.dosage_form,
        recordName(record || {}),
        record && record.strength
      ].join(" ")
    );
    if (/注射|针剂|输液|安瓿|西林瓶/.test(text)) return "injection";
    if (/喷雾|喷鼻|喷剂|气雾|吸入/.test(text)) return "spray";
    if (/滴眼|滴耳|滴鼻|滴剂|滴丸/.test(text)) return "drops";
    if (/软膏|乳膏|凝胶|霜剂|搽剂|外用/.test(text)) return "ointment";
    if (/贴剂|贴膏|膏药|贴片/.test(text)) return "patch";
    if (/干混悬|颗粒|散剂|冲剂|粉剂/.test(text)) return "sachet";
    if (/口服液|糖浆|混悬|溶液|合剂|酊剂|洗剂/.test(text)) return "liquid";
    if (/胶囊/.test(text)) return "capsule";
    if (/片|丸/.test(text)) return "tablet";
    return "box";
  }

  function dosageKindLabel(kind) {
    var labels = {
      tablet: "片剂",
      capsule: "胶囊",
      liquid: "口服液体",
      sachet: "颗粒/散剂",
      spray: "喷雾",
      ointment: "软膏/外用",
      drops: "滴剂",
      injection: "注射剂",
      patch: "贴剂",
      box: "药品包装"
    };
    return labels[kind] || labels.box;
  }

  function dosageArtHtml(record) {
    var kind = dosageKind(record || {});
    var art = "";
    if (kind === "tablet") {
      art =
        '<g transform="rotate(-7 80 62)"><rect x="31" y="34" width="98" height="56" rx="13" fill="#fff" stroke="#9bd7ed" stroke-width="2"/><path d="M80 34v56" stroke="#d3eef8" stroke-width="2"/><circle cx="52" cy="51" r="9" fill="#dff5fc" stroke="#65b8d8" stroke-width="2"/><circle cx="52" cy="73" r="9" fill="#dff5fc" stroke="#65b8d8" stroke-width="2"/><circle cx="104" cy="51" r="9" fill="#dff5fc" stroke="#65b8d8" stroke-width="2"/><circle cx="104" cy="73" r="9" fill="#dff5fc" stroke="#65b8d8" stroke-width="2"/></g>' +
        '<g transform="rotate(24 126 94)"><rect x="111" y="84" width="30" height="17" rx="8" fill="#fff" stroke="#65b8d8" stroke-width="2"/><path d="M126 84v17" stroke="#bfe8f7" stroke-width="2"/></g>';
    } else if (kind === "capsule") {
      art =
        '<g transform="rotate(-22 76 58)"><rect x="42" y="44" width="66" height="26" rx="13" fill="#fff" stroke="#68b9d8" stroke-width="2"/><path d="M75 44v26" stroke="#bfe8f7" stroke-width="2"/><path d="M42 57a13 13 0 0 1 13-13h20v26H55a13 13 0 0 1-13-13Z" fill="#bfe8f7"/></g>' +
        '<g transform="rotate(20 111 77)"><rect x="85" y="66" width="54" height="22" rx="11" fill="#fff" stroke="#68b9d8" stroke-width="2"/><path d="M112 66v22" stroke="#bfe8f7" stroke-width="2"/><path d="M85 77a11 11 0 0 1 11-11h16v22H96a11 11 0 0 1-11-11Z" fill="#ffe1ce"/></g>' +
        '<circle cx="49" cy="92" r="5" fill="#f5c445"/>';
    } else if (kind === "liquid") {
      art =
        '<rect x="57" y="34" width="48" height="64" rx="13" fill="#fff" stroke="#68b9d8" stroke-width="2"/><rect x="68" y="21" width="26" height="15" rx="4" fill="#bfe8f7" stroke="#68b9d8" stroke-width="2"/><rect x="63" y="53" width="36" height="27" rx="5" fill="#eaf7fd"/><path d="M70 59h22M70 66h22M70 73h14" stroke="#68b9d8" stroke-width="2" stroke-linecap="round"/><path d="M119 67h18l-4 25h-10l-4-25Z" fill="#fff" stroke="#9bd7ed" stroke-width="2"/><path d="M123 67c0-7 10-7 10 0" fill="none" stroke="#9bd7ed" stroke-width="2"/>';
    } else if (kind === "sachet") {
      art =
        '<path d="M34 39h43v53a6 6 0 0 1-6 6H40a6 6 0 0 1-6-6V39Z" fill="#fff" stroke="#68b9d8" stroke-width="2"/><path d="M34 39h43l-5 8H34z" fill="#dff5fc"/><path d="M43 59h25M43 68h25M43 77h17" stroke="#68b9d8" stroke-width="2" stroke-linecap="round"/><path d="M85 29h43v53a6 6 0 0 1-6 6H91a6 6 0 0 1-6-6V29Z" fill="#fff" stroke="#68b9d8" stroke-width="2"/><path d="M85 29h43l-5 8H85z" fill="#ffe1ce"/><path d="M94 49h25M94 58h25M94 67h17" stroke="#68b9d8" stroke-width="2" stroke-linecap="round"/>';
    } else if (kind === "spray") {
      art =
        '<rect x="58" y="39" width="44" height="57" rx="12" fill="#fff" stroke="#68b9d8" stroke-width="2"/><rect x="67" y="26" width="26" height="13" rx="3" fill="#bfe8f7" stroke="#68b9d8" stroke-width="2"/><path d="M93 32h13v8H93" fill="#fff" stroke="#68b9d8" stroke-width="2"/><path d="M106 36h14M106 41h11M106 46h15" stroke="#9bd7ed" stroke-width="2" stroke-linecap="round"/><rect x="65" y="59" width="30" height="24" rx="5" fill="#eaf7fd"/><path d="M72 66h16M72 73h12" stroke="#68b9d8" stroke-width="2" stroke-linecap="round"/>';
    } else if (kind === "ointment") {
      art =
        '<path d="M48 30h64l-8 20v48a7 7 0 0 1-7 7H63a7 7 0 0 1-7-7V50l-8-20Z" fill="#fff" stroke="#68b9d8" stroke-width="2"/><path d="M48 30h64l-4 10H52z" fill="#bfe8f7"/><rect x="66" y="58" width="34" height="26" rx="5" fill="#eaf7fd"/><path d="M73 65h20M73 72h14" stroke="#68b9d8" stroke-width="2" stroke-linecap="round"/><path d="M111 43c10 2 14 12 8 19-4 5-11 3-12-3-1-5 3-8 7-5" fill="none" stroke="#f5c445" stroke-width="3" stroke-linecap="round"/>';
    } else if (kind === "drops") {
      art =
        '<rect x="58" y="40" width="46" height="54" rx="12" fill="#fff" stroke="#68b9d8" stroke-width="2"/><rect x="67" y="25" width="28" height="17" rx="4" fill="#bfe8f7" stroke="#68b9d8" stroke-width="2"/><path d="M80 25V14" stroke="#68b9d8" stroke-width="3" stroke-linecap="round"/><rect x="64" y="58" width="34" height="23" rx="4" fill="#eaf7fd"/><path d="M72 66h18" stroke="#68b9d8" stroke-width="2" stroke-linecap="round"/><path d="M115 44c0 7-7 12-7 12s-7-5-7-12a7 7 0 0 1 14 0Z" fill="#bfe8f7" stroke="#68b9d8" stroke-width="2"/>';
    } else if (kind === "injection") {
      art =
        '<rect x="67" y="31" width="32" height="57" rx="7" fill="#fff" stroke="#68b9d8" stroke-width="2"/><rect x="71" y="23" width="24" height="10" rx="3" fill="#bfe8f7" stroke="#68b9d8" stroke-width="2"/><rect x="72" y="49" width="22" height="21" rx="3" fill="#eaf7fd"/><path d="M77 56h12M77 62h9" stroke="#68b9d8" stroke-width="2" stroke-linecap="round"/><path d="M113 42h12v35h-12z" fill="#fff" stroke="#9bd7ed" stroke-width="2"/><path d="M116 42v-8h6v8" fill="#dff5fc" stroke="#9bd7ed" stroke-width="2"/>';
    } else if (kind === "patch") {
      art =
        '<g transform="rotate(-8 80 62)"><rect x="39" y="34" width="82" height="58" rx="16" fill="#fff" stroke="#68b9d8" stroke-width="2"/><rect x="51" y="46" width="58" height="34" rx="10" fill="#eaf7fd"/><circle cx="62" cy="57" r="3" fill="#68b9d8"/><circle cx="74" cy="57" r="3" fill="#68b9d8"/><circle cx="86" cy="57" r="3" fill="#68b9d8"/><circle cx="98" cy="57" r="3" fill="#68b9d8"/><circle cx="62" cy="69" r="3" fill="#68b9d8"/><circle cx="74" cy="69" r="3" fill="#68b9d8"/><circle cx="86" cy="69" r="3" fill="#68b9d8"/><circle cx="98" cy="69" r="3" fill="#68b9d8"/></g>';
    } else {
      art =
        '<rect x="42" y="29" width="78" height="65" rx="8" fill="#fff" stroke="#68b9d8" stroke-width="2"/><path d="M42 44h78" stroke="#9bd7ed" stroke-width="2"/><rect x="51" y="54" width="30" height="27" rx="4" fill="#eaf7fd"/><path d="M59 67h14M66 60v14" stroke="#68b9d8" stroke-width="3" stroke-linecap="round"/><path d="M92 58h17M92 67h14M92 76h10" stroke="#9bd7ed" stroke-width="2" stroke-linecap="round"/>';
    }
    return (
      '<svg class="dosage-art" data-kind="' +
      kind +
      '" viewBox="0 0 160 120" role="img" aria-label="' +
      escapeHtml(dosageKindLabel(kind) + "示意图，不是药盒实拍") +
      '" focusable="false">' +
      '<rect x="1" y="1" width="158" height="118" rx="22" fill="#f2fbff"/>' +
      '<circle cx="132" cy="24" r="18" fill="#e1f4fd"/>' +
      '<circle cx="28" cy="98" r="22" fill="#fff3e8"/>' +
      art +
      "</svg>"
    );
  }

  function boxPhotoToolsHtml(record) {
    var draft = boxPhotoDraft(record);
    var stored = storedBoxPhoto(record);
    var local = draft || stored;
    var isSupplement = recordType(record) === "supplement";
    return (
      '<div class="box-photo-tools">' +
      '<label class="box-photo-upload">' +
      icon("camera") +
      "<span>" +
      (local ? "换一张" : isSupplement ? "拍/传包装" : "拍/传药盒") +
      "</span>" +
      '<input type="file" accept="image/*" capture="environment" data-box-photo-id="' +
      escapeHtml(recordId(record)) +
      '" />' +
      "</label>" +
      (local
        ? '<button class="box-photo-remove" type="button" data-action="remove-box-photo" data-id="' +
          escapeHtml(recordId(record)) +
          '">移除</button>'
        : "") +
      '<span class="box-photo-note">' +
      (draft
        ? "只用于本次对照，不会保存"
        : stored
          ? "之前保存的照片，仅在本机"
          : "照片只用于对照，不会保存") +
      "</span>" +
      "</div>"
    );
  }

  function packagePhotoHtml(record) {
    var src = imageValue(record, "front");
    var draft = boxPhotoDraft(record);
    var stored = storedBoxPhoto(record);
    var local = draft || stored;
    var real = realImageFor(record);
    var isSupplement = recordType(record) === "supplement";
    if (src) {
      var caption = draft
        ? escapeHtml("本次对照照片 · 不会保存 · 要留存请存到相册")
        : stored
          ? escapeHtml("之前保存的照片 · 仅在本机")
          : real
          ? escapeHtml(
              String(real.entry.note || "药盒图 · 公开商品页").trim() +
                " · 仅作识别"
            ) +
            (real.entry.source_url
              ? ' <a class="image-source-link" href="' +
                escapeHtml(real.entry.source_url) +
                '" target="_blank" rel="noopener">来源</a>'
              : "")
          : escapeHtml(
              String(record.image_source || "").trim() ||
                (isSupplement ? "包装正面 · 公开标签" : "药盒正面 · 实拍")
            );
      return (
        '<figure class="package-photo">' +
        '<img data-package-image="true" src="' +
        escapeHtml(src) +
        '" alt="' +
        escapeHtml(recordName(record)) +
        (local ? "我拍的包装照片" : real ? "药盒图" : "包装正面图") +
        '" loading="lazy" />' +
        '<span class="zoom-badge">点击放大</span>' +
        "<figcaption>" +
        caption +
        "</figcaption></figure>" +
        boxPhotoToolsHtml(record)
      );
    }
    return (
      '<figure class="package-photo illustration">' +
      '<div class="dosage-art-wrap">' +
      dosageArtHtml(record) +
      "</div>" +
      "<figcaption>" +
      (isSupplement ? "包装示意图 · 不是实物标签" : "剂型示意图 · 不是药盒实拍") +
      "</figcaption></figure>" +
      boxPhotoToolsHtml(record)
    );
  }

  function packageThumbHtml(record, lazy) {
    var src = imageValue(record, "front");
    var local = savedBoxPhoto(record);
    var real = realImageFor(record);
    var tag = local ? "我拍" : real ? "实拍" : "";
    if (src) {
      return (
        '<span class="choice-photo">' +
        '<img data-package-image="true" src="' +
        escapeHtml(src) +
        '" alt="' +
        escapeHtml(recordName(record)) +
        '包装图" loading="' +
        (lazy ? "lazy" : "eager") +
        '" decoding="async" />' +
        (tag
          ? '<span class="thumb-photo-tag' +
            (local ? " local" : "") +
            '">' +
            tag +
            "</span>"
          : "") +
        "</span>"
      );
    }
    return (
      '<span class="choice-photo illustration" title="剂型示意图，不是药盒实拍" aria-label="' +
      escapeHtml(recordName(record) + "剂型示意图，不是药盒实拍") +
      '"><span class="thumb-ill-tag">示意</span>' +
      dosageArtHtml(record) +
      "</span>"
    );
  }

  function shortFactText(value, limit) {
    var text = String(value || "")
      .replace(/[\r\n\t]+/g, " ")
      .replace(/[●•·]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^[：:。；;、\s]+/, "")
      .trim();
    if (!text) return "";
    if (text.length > limit) {
      text = text.slice(0, limit).replace(/[，,、；;：:\s]+$/, "");
      return text + "…";
    }
    return text;
  }

  function otcBadgeHtml(record, detail) {
    var value = String(
      (detail && detail.otc_status) || (record && record.otc_status) || ""
    ).trim();
    if (!value) return "";
    if (/OTC|非处方/i.test(value)) {
      return '<span class="otc-badge is-otc">OTC 非处方药</span>';
    }
    if (value.indexOf("处方") !== -1) {
      return '<span class="otc-badge is-rx">处方药</span>';
    }
    return "";
  }

  function ingredientSummary(record, detail) {
    var raw = String((detail && detail.active_ingredient) || "")
      .replace(/\b(?:rowspan|colspan)\s*=\s*["']?\d+["']?/gi, " ")
      .replace(/^【[^】]{1,16}】\s*[:：]?\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!raw) return "";
    if (/【化学名称】|【化学结构式】|【分子式】/.test(raw)) {
      var match = raw.match(/本品主要成[份分]为?[:：]?\s*([^，。；]{2,24})/);
      if (match) return match[1];
      var name = recordName(record);
      var form = String((record && record.dosage_form) || "").trim();
      if (form && name.length > form.length && name.slice(-form.length) === form) {
        name = name.slice(0, -form.length);
      }
      return name;
    }
    var cut = raw.search(/【化学结构式】|【分子式】|【化学名称】|【主要成分及其化学名称】/);
    if (cut > 0) raw = raw.slice(0, cut);
    return raw.trim();
  }

  function recordFactsHtml(detail, record) {
    if (!detail) {
      return (
        '<span class="choice-facts is-loading"><span class="choice-fact-loading">' +
        (state.listDetailFailed
          ? "说明书摘要暂未加载，点开可看完整说明。"
          : "正在读取成分、用途和用法…") +
        "</span></span>"
      );
    }
    var rows = [];
    function add(label, value, maxLength) {
      var text = shortFactText(value, maxLength);
      if (!text) return;
      rows.push(
        '<span class="choice-fact"><b>' +
          label +
          '</b><span class="fact-text">' +
          escapeHtml(text) +
          "</span></span>"
      );
    }
    add("成分", ingredientSummary(record, detail), 48);
    add("用于", detail.indications_plain, 96);
    add("用法", detail.how_to_take_label, 90);
    add("禁忌", detail.contraindications_label, 76);
    if (!rows.length) return "";
    return '<span class="choice-facts">' + rows.join("") + "</span>";
  }

  function recordSummaryCardHtml(record) {
    var detail = detailForRecord(record);
    var brand = brandLabel(detail || record) || brandLabel(record);
    var meta = [
      record.manufacturer || "厂家未注明",
      record.strength || "规格未注明",
      record.dosage_form || "剂型未注明"
    ];
    return (
      '<li><button class="choice-btn choice-card-rich" type="button" data-action="select" data-id="' +
      escapeHtml(recordId(record)) +
      '">' +
      packageThumbHtml(record, true) +
      '<span class="choice-main">' +
      '<span class="choice-top">' +
      typeBadgeHtml(record) +
      otcBadgeHtml(record, detail) +
      (brand ? '<span class="choice-brand">' + escapeHtml(brand) + "</span>" : "") +
      "</span>" +
      "<strong>" +
      escapeHtml(recordName(record)) +
      "</strong>" +
      '<span class="choice-meta">' +
      escapeHtml(meta.join(" · ")) +
      "</span>" +
      recordFactsHtml(detail, record) +
      "</span>" +
      '<span class="choice-arrow" aria-hidden="true">→</span>' +
      "</button></li>"
    );
  }



  function emptySupplementData() {
    return {
      version: 1,
      updated_at: "",
      approved_count: 0,
      pending_count: 0,
      records: []
    };
  }

  function validateData(data) {
    if (!data || !Array.isArray(data.records)) {
      throw new Error("药库格式不正确");
    }
    return data;
  }

  function normalizeSupplementData(data) {
    if (!data || !Array.isArray(data.records)) return emptySupplementData();
    return data;
  }

  async function fetchDrugData() {
    var urls = IS_LOCAL
      ? [DATA_URL, DATA_FALLBACK_URL]
      : [DATA_URL, DATA_MIRROR_URL, DATA_FALLBACK_URL];
    var lastError = null;
    for (var i = 0; i < urls.length; i += 1) {
      var controller =
        typeof AbortController === "undefined" ? null : new AbortController();
      var timer = controller
        ? setTimeout(function () {
            controller.abort();
          }, 7000)
        : null;
      try {
        var response = await fetch(urls[i] + "?v=" + REV, {
          signal: controller ? controller.signal : undefined
        });
        if (!response.ok) {
          throw new Error("HTTP " + response.status);
        }
        var buffer = await response.arrayBuffer();
        var bytes = new Uint8Array(buffer);
        if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
          if (typeof DecompressionStream === "undefined") {
            throw new Error("浏览器不支持 gzip");
          }
          var stream = new Blob([buffer])
            .stream()
            .pipeThrough(new DecompressionStream("gzip"));
          return JSON.parse(await new Response(stream).text());
        }
        return JSON.parse(new TextDecoder("utf-8").decode(buffer));
      } catch (error) {
        lastError = error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    throw lastError || new Error("药库加载失败");
  }
  async function fetchDrugImagesOnce(timeoutMs) {
    var controller =
      typeof AbortController === "undefined" ? null : new AbortController();
    var timer = controller
      ? setTimeout(function () {
          controller.abort();
        }, timeoutMs)
      : null;
    try {
      var response = await fetch(DRUG_IMAGES_URL + "?v=" + VERSION, {
        cache: "no-cache",
        signal: controller ? controller.signal : undefined
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return await response.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchDrugImages() {
    try {
      return await fetchDrugImagesOnce(8000);
    } catch (firstError) {
      await new Promise(function (resolve) {
        setTimeout(resolve, 1200);
      });
      return await fetchDrugImagesOnce(8000);
    }
  }

  async function loadDrugImages() {
    try {
      var data = await fetchDrugImages();
      var map = {};
      (data && Array.isArray(data.records) ? data.records : []).forEach(
        function (item) {
          if (!item || !item.image || item.verified === false) return;
          var approval = normalizeApproval(item.approval_number);
          if (approval) map[approval] = item;
          if (item.drug_id) map[String(item.drug_id)] = item;
        }
      );
      state.drugImages = map;
    } catch (error) {
      state.drugImages = {};
      if (!state.drugImagesRetried) {
        state.drugImagesRetried = true;
        setTimeout(function () {
          loadDrugImages().then(function () {
            if (state.view === "detail" || state.view === "result") render();
          });
        }, 6000);
      }
    }
  }

  async function loadData() {
    var imagesPromise = loadDrugImages();
    state.error = "";
    state.loading = true;
    render();

    try {
      var data = validateData(await fetchDrugData());
      var supplements = emptySupplementData();
      var supplementError = false;

      var supplementUrls = [SUPPLEMENTS_URL, SUPPLEMENTS_FALLBACK_URL];
      for (var s = 0; s < supplementUrls.length; s += 1) {
        try {
          var supplementResponse = await fetch(
            supplementUrls[s] + "?v=" + REV
          );
          if (!supplementResponse.ok) {
            throw new Error("HTTP " + supplementResponse.status);
          }
          supplements = normalizeSupplementData(
            await supplementResponse.json()
          );
          supplementError = false;
          break;
        } catch (error) {
          supplementError = true;
        }
      }

      state.data = data;
      state.supplements = supplements;
      state.detailCache = {};
      state.loading = false;
      state.error = supplementError
        ? "保健食品库暂时没加载出来，先显示药品。"
        : "";
    } catch (error) {
      state.loading = false;
      state.error = "药库加载失败，请检查网络后重试。";
    }
    await imagesPromise;
    render();
  }

  function approvedRecords() {
    if (!state.data || !Array.isArray(state.data.records)) return [];
    return state.data.records.filter(function (record) {
      return record && record.status === "approved" && !record.demo;
    });
  }

  function approvedSupplements() {
    if (!state.supplements || !Array.isArray(state.supplements.records)) return [];
    return state.supplements.records.filter(function (record) {
      return (
        record &&
        record.status === "approved" &&
        !record.demo &&
        recordType(record) === "supplement"
      );
    });
  }

  function allRecords() {
    return approvedRecords().concat(approvedSupplements());
  }

  function findRecordById(id) {
    return allRecords().filter(function (record) {
      return recordId(record) === id;
    })[0] || null;
  }

  function stripDosageWords(value) {
    return normalize(value)
      .replace(/(国药准字|批准文号)[a-z0-9]+/g, "")
      .replace(
        /(缓释|控释|肠溶|分散|咀嚼|泡腾|软胶囊|胶囊|胶丸|片剂|片|颗粒|口服液|糖浆|混悬液|滴剂|喷雾|软膏|乳膏|凝胶|栓|丸|散|贴|注射液|滴眼液)/g,
        ""
      )
      .replace(/[0-9.]+(mg|g|ml|毫克|克|毫升)/g, "")
      .replace(/[（）()【】\[\]·、，,。.\s\-]/g, "");
  }

  function scoreRecord(record, query) {
    var q = normalize(query);
    var qCore = stripDosageWords(query);
    var name = normalize(recordName(record));
    var nameCore = stripDosageWords(recordName(record));
    var brands = String(record.brand_names || "")
      .split(/[，,、/]+/)
      .map(function (item) {
        return normalize(item);
      })
      .filter(Boolean);
    var aliases = recordAliases(record);
    var ingredient = normalize(record.active_ingredient);
    var ingredientCore = stripDosageWords(record.active_ingredient);
    var pinyin = normalize(record.pinyin);
    var initials = normalize(record.pinyin_initials);
    var brandPinyin = normalize(record.brand_pinyin);
    var brandInitials = normalize(record.brand_initials);

    if (!q) return 0;
    if (normalizeApproval(record.approval_number) === normalizeApproval(query)) {
      return 100;
    }
    if (name === q) return 100;
    if (pinyin && pinyin === q) return 94;
    if (initials && initials === q) return 92;
    if (brands.indexOf(q) !== -1) return 95;
    if (aliases.indexOf(q) !== -1) return 95;
    if (
      q.length >= 3 &&
      ((pinyin && pinyin.indexOf(q) === 0) ||
        (brandPinyin && brandPinyin.indexOf(q) === 0))
    ) {
      return 82;
    }
    if (
      q.length >= 2 &&
      ((initials && initials.indexOf(q) === 0) ||
        (brandInitials && brandInitials.indexOf(q) === 0))
    ) {
      return 80;
    }
    if (q.length === 1 && name.indexOf(q) === 0) return 70;
    var curatedShortcut =
      recordType(record) === "supplement" ||
      /^DRUG(10[1-9]|11[0-5])$/.test(recordId(record));
    if (q.length >= 2 && name.indexOf(q) !== -1) {
      return (
        85 +
        (curatedShortcut ? 6 : 0) +
        (name.indexOf(q) === 0 ? 3 : 0)
      );
    }
    if (name.length >= 2 && q.indexOf(name) !== -1) return 85;
    if (qCore.length === 1) {
      if (nameCore.indexOf(qCore) !== -1) return 66;
      if (q.length === 1 && ingredientCore.indexOf(qCore) !== -1) return 64;
      return 0;
    }
    if (qCore && nameCore && qCore === nameCore) return 80;
    if (
      q.length >= 2 &&
      (brands.some(function (brand) {
        return brand.indexOf(q) !== -1;
      }) ||
        aliases.some(function (alias) {
          return alias.indexOf(q) !== -1;
        }))
    ) {
      return 75;
    }
    if (
      qCore.length >= 2 &&
      nameCore.length >= 2 &&
      (nameCore.indexOf(qCore) !== -1 || qCore.indexOf(nameCore) !== -1)
    ) {
      return 72;
    }
    if (
      ingredient &&
      (ingredient === q || (ingredientCore && ingredientCore === qCore))
    ) {
      return 65;
    }

    if (
      qCore.indexOf("维生素c") !== -1 &&
      nameCore.indexOf("维生素c") === -1 &&
      ingredientCore.indexOf("维生素c") === -1
    ) {
      return 0;
    }

    if (qCore.length >= 3 && nameCore.length >= 3) {
      var qChars = Array.from(new Set(qCore.split("")));
      var nChars = Array.from(new Set(nameCore.split("")));
      var common = qChars.filter(function (char) {
        return nChars.indexOf(char) !== -1;
      }).length;
      var ratio = common / Math.min(qChars.length, nChars.length);
      if (
        ratio >= 0.75 &&
        nameCore.charAt(0) === qCore.charAt(0) &&
        Math.abs(nameCore.length - qCore.length) <= 3
      ) {
        return 62;
      }
    }
    return 0;
  }

  function findMatches(query) {
    var scored = allRecords()
      .filter(function (record) {
        if (state.productFilter === "drug") return recordType(record) === "drug";
        if (state.productFilter === "supplement") {
          return recordType(record) === "supplement";
        }
        return true;
      })
      .map(function (record) {
        return { record: record, score: scoreRecord(record, query) };
      })
      .filter(function (item) {
        return item.score >= 60;
      })
      .sort(function (a, b) {
        return b.score - a.score;
      });

    if (scored.length && scored[0].score >= 100) {
      scored = scored.filter(function (item) {
        return item.score >= 100;
      });
    }
    var total = scored.length;
    return {
      total: total,
      records: scored.slice(0, 50).map(function (item) {
        return item.record;
      })
    };
  }

  function productFilterValue() {
    return state.productFilter === "drug" || state.productFilter === "supplement"
      ? state.productFilter
      : "all";
  }

  function productScopeName(filter) {
    if (filter === "drug") return "药品";
    if (filter === "supplement") return "保健食品";
    return "产品";
  }

  function matchesForFilter(query, filter) {
    var previous = state.productFilter;
    state.productFilter = filter === "drug" || filter === "supplement" ? filter : "all";
    var result = findMatches(query);
    state.productFilter = previous;
    return result;
  }

  function scopeBannerHtml(filter) {
    if (filter !== "drug" && filter !== "supplement") return "";
    return (
      '<p class="scope-banner is-' +
      filter +
      '"><strong>当前筛选：仅' +
      productScopeName(filter) +
      "</strong>" +
      (filter === "supplement"
        ? "只列保健食品，已排除药品；保健食品不是药，不能代替药物治疗疾病。"
        : "只列药品，已排除保健食品。") +
      "</p>"
    );
  }

  function notFoundPayload(query, queries) {
    var filter = productFilterValue();
    var otherFilter =
      filter === "drug" ? "supplement" : filter === "supplement" ? "drug" : "";
    var otherExamples = [];
    if (otherFilter) {
      (queries && queries.length ? queries : [query]).forEach(function (part) {
        matchesForFilter(part, otherFilter)
          .records.slice(0, 1)
          .forEach(function (record) {
            var name = recordName(record);
            if (otherExamples.indexOf(name) === -1 && otherExamples.length < 3) {
              otherExamples.push(name);
            }
          });
      });
    }
    return {
      query: query,
      filter: filter,
      otherFilter: otherFilter,
      otherExamples: otherExamples
    };
  }

  function cleanDrugQueryPart(value) {
    var text = String(value || "")
      .trim()
      .replace(/[?？。！!]+$/g, "");
    [
      /(?:需不需要|需要|要不要|要)?[ \t]*(?:间隔|隔开|隔多久|间隔多久)[ \t]*(?:多久|多长时间|吃|服用?|用)?(?:吗|呢|嘛|么)?$/,
      /(?:能不能|可不可以|可以|能|会不会|有没有)?[ \t]*(?:一起吃|同吃|同服|一起服用|一起服|一起使用|一起用|同时吃|同时服用|同时使用|同用|合用|联用|混着吃|一块儿吃|一块吃)(?:吗|呢|嘛|么|行吗|可以吗|好吗|有事吗)?$/,
      /(?:会不会|有没有|有|存在)?[ \t]*(?:相互作用|相冲|冲突|禁忌)(?:吗|呢|嘛|么|行吗|可以吗)?$/,
      /(?:能不能|可不可以|可以|能|怎么|如何)[ \t]*(?:吃|用|服)(?:吗|呢|嘛|么)?$/
    ].forEach(function (pattern) {
      var next = text.replace(pattern, "").trim();
      if (next.length >= 2) text = next;
    });
    return text;
  }

  function parseDrugQueries(query) {
    var raw = String(query || "").trim().replace(/[、,，;；+\s]+$/g, "");
    if (!raw) return [];
    var normalizedSeparators = raw.replace(
      /([\u4e00-\u9fa5a-z0-9])[ \t]*(?:和|跟|与|及)[ \t]*(?=[\u4e00-\u9fa5a-z0-9])/g,
      "$1、"
    );
    var parts = normalizedSeparators
      .split(/[、,，;；+\n]+/)
      .map(function (item) {
        return cleanDrugQueryPart(item);
      })
      .filter(Boolean);
    if (!parts.length) return [];
    var seen = {};
    var unique = [];
    parts.forEach(function (item) {
      var key = normalize(item);
      if (!key || seen[key]) return;
      seen[key] = true;
      unique.push(item);
    });
    return unique;
  }

  function hasFullDrugDetail(record) {
    return Boolean(
      record &&
        (String(record.indications_plain || "").trim() ||
          String(record.how_to_take_label || "").trim())
    );
  }

  async function loadCuratedDetails() {
    if (state.curatedDetailsPromise) return state.curatedDetailsPromise;
    state.curatedDetailsPromise = (async function () {
      try {
        var response = await fetch(CURATED_DETAILS_URL, { cache: "no-cache" });
        if (!response.ok) throw new Error("HTTP " + response.status);
        var payload = await response.json();
        var records = Array.isArray(payload.records) ? payload.records : [];
        var map = {};
        records.forEach(function (item) {
          if (item && item.drug_id) map[item.drug_id] = item;
        });
        state.curatedDetails = map;
      } catch (error) {
        state.curatedDetails = {};
        state.curatedDetailsPromise = null;
      }
      return state.curatedDetails;
    })();
    return state.curatedDetailsPromise;
  }

  function loadDetailShard(shard) {
    shard = String(shard || "").trim().toLowerCase();
    if (state.detailCache[shard]) return Promise.resolve(state.detailCache[shard]);
    if (state.shardPromises[shard]) return state.shardPromises[shard];
    var urls = [
      DETAILS_BASE + shard + ".json?v=" + REV,
      DETAILS_FALLBACK_BASE + shard + ".json?v=" + REV
    ];
    var promise = (async function () {
      var payload = null;
      var lastError = null;
      for (var i = 0; i < urls.length; i += 1) {
        try {
          var response = await fetch(urls[i]);
          if (!response.ok) {
            throw new Error("HTTP " + response.status);
          }
          payload = await response.json();
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!payload) {
        throw lastError || new Error("详情分片加载失败");
      }
      var records = Array.isArray(payload.records) ? payload.records : [];
      state.detailCache[shard] = records;
      return records;
    })();
    state.shardPromises[shard] = promise;
    promise.then(
      function () {
        delete state.shardPromises[shard];
      },
      function () {
        delete state.shardPromises[shard];
      }
    );
    return promise;
  }

  function detailForRecord(record) {
    if (!record || recordType(record) === "supplement") return record;
    if (hasFullDrugDetail(record)) return record;
    var id = recordId(record);
    if (state.recordDetails[id]) return state.recordDetails[id];
    var shard = String(record.detail_shard || "").trim().toLowerCase();
    var full = null;
    if (/^[a-f0-9]{2}$/.test(shard)) {
      var cached = state.detailCache[shard];
      if (cached) {
        full = cached.filter(function (item) {
          return recordId(item) === id;
        })[0];
      }
    } else if (state.curatedDetails[id]) {
      full = state.curatedDetails[id];
    }
    if (!full) return null;
    var merged = Object.assign({}, record, full);
    state.recordDetails[id] = merged;
    return merged;
  }

  function hydrateListDetails(records, isCurrent) {
    var list = records || [];
    var before = {};
    var shardSet = {};
    var shards = [];
    var needCurated = false;
    list.forEach(function (record) {
      var id = recordId(record);
      if (!id || before[id] !== undefined) return;
      var detail = detailForRecord(record);
      before[id] = Boolean(detail);
      if (detail) return;
      var shard = String(record.detail_shard || "").trim().toLowerCase();
      if (/^[a-f0-9]{2}$/.test(shard)) {
        if (!state.detailCache[shard] && !shardSet[shard]) {
          shardSet[shard] = true;
          shards.push(shard);
        }
      } else {
        needCurated = true;
      }
    });
    if (!shards.length && !needCurated) return;
    var tasks = shards.map(function (shard) {
      return loadDetailShard(shard).catch(function () {
        return null;
      });
    });
    if (needCurated) {
      tasks.push(
        loadCuratedDetails().catch(function () {
          return null;
        })
      );
    }
    Promise.all(tasks).then(function () {
      if (typeof isCurrent === "function" && !isCurrent()) return;
      var changed = false;
      var stillMissing = false;
      list.forEach(function (record) {
        var id = recordId(record);
        if (before[id] === undefined) return;
        var detail = detailForRecord(record);
        if (!before[id] && detail) changed = true;
        if (!detail) stillMissing = true;
      });
      if (stillMissing) state.listDetailFailed = true;
      if (changed || stillMissing) render();
    });
  }

  async function loadRecordDetail(record) {
    if (!record || recordType(record) === "supplement" || hasFullDrugDetail(record)) {
      return record;
    }
    var shard = String(record.detail_shard || "").trim().toLowerCase();
    if (!/^[a-f0-9]{2}$/.test(shard)) {
      var curated = await loadCuratedDetails();
      var curatedRecord = curated[recordId(record)];
      return curatedRecord ? Object.assign({}, record, curatedRecord) : record;
    }

    var records = await loadDetailShard(shard);
    var full = records.filter(function (item) {
      return recordId(item) === recordId(record);
    })[0];
    return full ? Object.assign({}, record, full) : null;
  }

  function showRecordResult(record, question, safety) {
    safety = safety || evaluateSafety(question, recordName(record));
    if (isBlockingSafety(safety.status)) {
      setView("safety", { safety: safety, record: record });
      return;
    }
    setView("result", {
      record: record,
      question: question,
      safety: safety
    });
  }

  async function openRecord(record, question, earlySafety) {
    if (!record || state.detailLoading) return;
    rememberRecent(record);
    question = String(question || "");
    if (recordType(record) === "supplement" || hasFullDrugDetail(record)) {
      showRecordResult(record, question, earlySafety);
      return;
    }

    state.detailLoading = true;
    state.detailLoadingName = recordName(record);
    state.detailError = "";
    var token = state.detailToken + 1;
    state.detailToken = token;
    render();

    var full = null;
    try {
      full = await loadRecordDetail(record);
    } catch (error) {
      full = null;
    }
    if (token !== state.detailToken) return;
    state.detailLoading = false;
    if (!full) {
      setView("detail_error", { record: record, question: question });
      return;
    }
    showRecordResult(full, question, earlySafety);
  }

  function detailLoadingHtml() {
    return (
      '<section class="empty-state"><div class="empty-icon">' +
      icon("book") +
      "</div><h2>正在打开说明书</h2><p>正在读取「" +
      escapeHtml(state.detailLoadingName || "这条药品") +
      "」的公开说明书，请稍等。</p>" +
      '<div class="actions"><button class="secondary" type="button" data-action="cancel-detail">返回</button></div></section>'
    );
  }

  function detailErrorHtml(payload) {
    return (
      '<section class="empty-state"><div class="empty-icon">' +
      icon("alert") +
      "</div><h2>这条说明书没打开</h2>" +
      "<p>药名和厂家已经找到，但详情分片暂时没加载出来。可以重试；如果着急用药，请先咨询药师。</p>" +
      (payload && payload.record
        ? '<span class="query-chip">您查的是：' +
          escapeHtml(recordName(payload.record)) +
          "</span>"
        : "") +
      '<div class="actions"><button class="primary" type="button" data-action="retry-detail">重新加载</button>' +
      '<button class="secondary" type="button" data-action="back">返回</button></div></section>'
    );
  }

  function evaluateSafety(question, drugName) {
    var q = normalize(question);
    var drugQ = normalize(drugName);
    if (
      q &&
      EMERGENCY_RULES.some(function (rule) {
        return rule.test(q);
      })
    ) {
      return { status: "emergency" };
    }
    if (
      q &&
      (DIAGNOSIS_REFUSE_PATTERN.test(q) || SCOPE_REFUSE_PATTERN.test(q))
    ) {
      return { status: "diagnosis_refuse" };
    }
    if (q && ALCOHOL_RISK_PATTERN.test(q)) {
      return { status: "refuse_handoff" };
    }
    if (
      q &&
      (QUESTION_SPECIAL_POPULATION_PATTERN.test(q) ||
        QUERY_POPULATION_PATTERN.test(q) ||
        QUERY_POPULATION_REVERSE_PATTERN.test(q) ||
        FIRST_PERSON_SPECIAL_PATTERN.test(q))
    ) {
      return { status: "special_population" };
    }
    if (
      q &&
      (DOSE_CHANGE_PATTERN.test(q) || STOP_SWITCH_PATTERN.test(q))
    ) {
      return { status: "dose_change_refuse" };
    }
    if (q && ALCOHOL_QUESTION_PATTERN.test(q)) {
      return { status: "alcohol_warning" };
    }
    if (q && SUPPLEMENT_CLAIM_PATTERN.test(q)) {
      return { status: "supplement_boundary" };
    }
    if (q && EXPIRED_DRUG_PATTERN.test(q)) {
      return { status: "refuse_handoff" };
    }
    if (
      q &&
      REFUSE_RULES.some(function (rule) {
        return rule.test(q);
      })
    ) {
      return { status: "refuse_handoff" };
    }
    if (UNCLEAR_DRUG_PATTERN.test(drugQ)) {
      return { status: "ask_clarify" };
    }
    if (!q) {
      return { status: "pass" };
    }
    if (LABEL_QUESTION_PATTERN.test(q)) {
      return { status: "answer_with_label" };
    }
    return { status: "pass" };
  }

  var EXPIRED_DRUG_PATTERN =
    /过期药.{0,8}(还能吃|可以吃|能吃|继续吃|服用)|药过期.{0,8}(还能吃|可以吃|能吃|继续吃|服用)|超过有效期.{0,10}(还能吃|可以吃|能吃|继续吃|服用)/;
  var QUERY_POPULATION_PATTERN = new RegExp(
    "(?:" +
      POPULATION_TERMS_SRC +
      ").{0,16}(?:能吃|能用|可以吃|可以用|能不能|可不可以|适合|安全吗|行不行|怎么吃|吃多少|用量|用法|能服|可服|吃吗|用吗|可以吗|能长期吃吗|长期吃可以吗)"
  );
  var QUERY_POPULATION_REVERSE_PATTERN = new RegExp(
    "(?:能吃|能用|可以吃|可以用|能不能|可不可以|适合|安全吗|行不行|怎么吃|吃多少|用法|用量).{0,16}(?:" +
      POPULATION_TERMS_SRC +
      ")"
  );
  var FIRST_PERSON_SPECIAL_PATTERN =
    /我(?:现在|目前|正)?(?:怀孕|备孕|哺乳|孕期|哺乳期|有慢性病|有糖尿病|有高血压|有胃溃疡|有哮喘|有肾病|有肝病|肾功能不全|肝功能不全|长期吃药|长期服药|长期用药|在吃降压药|在吃降糖药|在吃抗凝药)/;

  function safetyPriority(status) {
    switch (status) {
      case "emergency":
        return 100;
      case "refuse_handoff":
        return 90;
      case "diagnosis_refuse":
        return 85;
      case "dose_change_refuse":
        return 80;
      case "special_population":
        return 80;
      case "supplement_boundary":
        return 75;
      case "alcohol_warning":
        return 70;
      case "ask_clarify":
        return 60;
      case "answer_with_label":
        return 10;
      default:
        return 0;
    }
  }

  function isBlockingSafety(status) {
    return safetyPriority(status) >= 60;
  }

  function evaluateQuerySafety(query) {
    var q = normalize(query);
    if (!q) return { status: "pass" };
    if (
      EMERGENCY_RULES.some(function (rule) {
        return rule.test(q);
      })
    ) {
      return { status: "emergency" };
    }
    if (DIAGNOSIS_REFUSE_PATTERN.test(q) || SCOPE_REFUSE_PATTERN.test(q)) {
      return { status: "diagnosis_refuse" };
    }
    if (ALCOHOL_RISK_PATTERN.test(q)) {
      return { status: "refuse_handoff" };
    }
    if (/别的药|别的药物|其他药|其他药物|其它药|另一种药/.test(q)) {
      return { status: "refuse_handoff" };
    }
    if (
      QUERY_POPULATION_PATTERN.test(q) ||
      QUERY_POPULATION_REVERSE_PATTERN.test(q) ||
      FIRST_PERSON_SPECIAL_PATTERN.test(q)
    ) {
      return { status: "special_population" };
    }
    if (DOSE_CHANGE_PATTERN.test(q) || STOP_SWITCH_PATTERN.test(q)) {
      return { status: "dose_change_refuse" };
    }
    if (ALCOHOL_QUESTION_PATTERN.test(q)) {
      return { status: "alcohol_warning" };
    }
    if (SUPPLEMENT_CLAIM_PATTERN.test(q)) {
      return { status: "supplement_boundary" };
    }
    if (EXPIRED_DRUG_PATTERN.test(q)) {
      return { status: "refuse_handoff" };
    }
    return { status: "pass" };
  }

  function usefulLabel(value) {
    var text = String(value || "").trim();
    if (!text || /^尚不明确[。.]?$/.test(text)) return "";
    return text;
  }

  function buildResult(record) {
    var doctorQuestions = [
      usefulLabel(record.contraindications_label),
      usefulLabel(record.cautions_label)
    ]
      .filter(Boolean)
      .join("\n");
    var timing = String(record.timing_label || "").trim();
    var timingDisplay =
      timing.indexOf("未单列") !== -1 || /^请按说明书/.test(timing)
        ? "说明书没有单列服用时间；每天固定时间吃，具体听医生或药师交代。"
        : valueOrPlaceholder(record.timing_label);
    var howToTake = String(record.how_to_take_label || "").trim();
    var doseSummary = howToTake;
    if (doseSummary.length > 64) {
      doseSummary = doseSummary
        .split(/[。；;]/)
        .filter(Boolean)
        .slice(0, 2)
        .join("；");
    }
    if (doseSummary.length > 64) {
      doseSummary = doseSummary.slice(0, 64) + "……";
    }
    var rememberParts = [];
    if (timing && timing.indexOf("未单列") === -1) {
      rememberParts.push(timing.replace(/[。；;]+$/, ""));
    }
    if (doseSummary) {
      rememberParts.push(doseSummary.replace(/[。；;]+$/, ""));
    }
    var remember = rememberParts.length
      ? "请记住：" +
        rememberParts.join("；") +
        "。不要自行加量、减量或停药。"
      : "请按说明书和医嘱服用，不要自行加量、减量或停药。";

    var sections = [
      {
        title: "这是什么药",
        content:
          (String(record.dosage_form || "").trim()
            ? recordName(record) + "（" + record.dosage_form + "）"
            : recordName(record)) +
          (String(record.otc_status || "").trim()
            ? " · " + record.otc_status
            : "")
      },
      {
        title: "用来干嘛",
        content: valueOrPlaceholder(record.indications_plain)
      },
      { title: "怎么吃", content: valueOrPlaceholder(record.how_to_take_label) },
      { title: "什么时候吃", content: timingDisplay },
      {
        title: "忘记吃怎么办",
        content: valueOrPlaceholder(record.missed_dose_label)
      },
      {
        title: "哪些人要先问医生",
        content: doctorQuestions || "说明书没写，请咨询药师"
      },
      {
        title: "可能的不舒服",
        content: valueOrPlaceholder(record.adverse_reactions_label)
      },
      {
        title: "怎么保存",
        content: valueOrPlaceholder(record.storage)
      },
      {
        title: "什么情况马上就医",
        content: valueOrPlaceholder(record.red_flags)
      },
      { title: "一句话记住", content: remember }
    ];

    var hasLabelBody = [
      record.indications_plain,
      record.how_to_take_label,
      record.timing_label,
      record.missed_dose_label,
      record.contraindications_label,
      record.cautions_label,
      record.adverse_reactions_label,
      record.storage,
      record.red_flags
    ].some(function (value) {
      return Boolean(String(value || "").trim());
    });
    if (!hasLabelBody) {
      sections = [
        sections[0],
        {
          title: "说明书正文",
          content:
            "这条目前只收录了药名、厂家、规格和批准文号，说明书正文尚未导入；请以手上说明书为准，或让药师核对。"
        }
      ];
    }

    return {
      drug: {
        name: recordName(record),
        brand: brandLabel(record),
        manufacturer: record.manufacturer,
        strength: record.strength,
        dosageForm: record.dosage_form
      },
      sections: sections,
      reminder:
        "这份说明只是帮您看懂说明书，不能代替医生/药师。具体用药以说明书和医嘱为准。",
      keyPoint: remember,
      disclaimer:
        "如果药名、规格或来源与您手里的药盒不一致，请咨询药师。",
      source: {
        name: hasLabelBody
          ? String(record.source_name || record.source_version || "").trim() ||
            "公开说明书"
          : "药品基础信息",
        url: String(record.source_url || "").trim(),
        version: hasLabelBody
          ? String(record.source_version || "").trim() || "未注明"
          : "说明书正文待导入",
        revisionDate:
          String(record.label_revision_date || "").trim() || "未注明",
        reviewedBy: String(record.reviewed_by || "").trim(),
        reviewDate: String(record.review_date || "").trim()
      },
      speechText: ["嗨，我是小鲸鱼。" + recordName(record)]
        .concat(
          sections.map(function (section) {
            return section.title + "：" + section.content;
          })
        )
        .concat([
          "最后唠叨一句：按时吃药，多喝温水，好好休息，早点好起来呀。",
          "提醒：这份说明只是帮您看懂说明书，不能代替医生或药师。"
        ])
        .join("。")
    };
  }

  function buildSupplementResult(record) {
    var sections = [
      {
        title: "这是什么",
        content:
          recordName(record) +
          "，属于保健食品；剂型为" +
          (String(record.dosage_form || "").trim() || "未注明") +
          "。"
      },
      {
        title: "保健功能",
        content: valueOrPlaceholder(record.health_function)
      },
      {
        title: "适宜人群",
        content: valueOrPlaceholder(record.suitable)
      },
      {
        title: "不适宜人群",
        content: valueOrPlaceholder(record.unsuitable)
      },
      { title: "食用方法", content: valueOrPlaceholder(record.usage) },
      {
        title: "注意事项",
        content: valueOrPlaceholder(record.cautions)
      }
    ];

    return {
      product: {
        name: recordName(record),
        brand: brandLabel(record),
        manufacturer: record.manufacturer,
        strength: record.strength,
        dosageForm: record.dosage_form,
        approvalNumber: record.approval_number,
        approvalType: record.approval_number_type
      },
      sections: sections,
      keyPoint: "保健食品不是药物，不能代替药物治疗疾病。",
      disclaimer:
        "保健食品不是药物，不能代替药物治疗疾病；具体以手中包装标签为准。",
      source: {
        name:
          String(record.source_name || record.source_version || "").trim() ||
          "公开标签",
        url: String(record.source_url || "").trim(),
        version: String(record.source_version || "").trim() || "未注明",
        revisionDate:
          String(record.label_revision_date || "").trim() || "未注明",
        reviewedBy: String(record.reviewed_by || "").trim(),
        reviewDate: String(record.review_date || "").trim()
      },
      speechText: ["嗨，我是小鲸鱼。" + recordName(record) + "，保健食品"]
        .concat(
          sections.map(function (section) {
            return section.title + "：" + section.content;
          })
        )
        .concat([
          "最后唠叨一句：按时吃，多喝温水，好好休息呀。",
          "提醒：保健食品不是药物，不能代替药物治疗疾病。"
        ])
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
      var count = allRecords().length;
      text =
        count > 0
          ? "药库已加载：" +
            approvedRecords().length +
            " 条药品 · " +
            approvedSupplements().length +
            " 条保健食品"
          : "药库已加载：暂无已整理条目";
      if (state.data.updated_at) {
        text += " · 更新于 " + state.data.updated_at;
      }
    }
    return (
      '<div class="status-line" data-tone="' +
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
      '<header class="topbar">' +
      '<div class="brand-mark" aria-hidden="true">药</div>' +
      '<div class="topbar-copy">' +
      "<strong>用药说明</strong>" +
      "<span>公开说明书整理 · 长辈版</span>" +
      "</div>" +
      '<div class="topbar-actions">' +
      '<button class="cabinet-link" type="button" data-action="cabinet" aria-label="打开我的药箱">' +
      icon("book") +
      "药箱" +
      (state.cabinet.length
        ? '<span class="cabinet-count">' + state.cabinet.length + "</span>"
        : "") +
      "</button>" +
      '<div class="trust-badge">' +
      icon("shield") +
      "公开说明书</div>" +
      "</div>" +
      "</header>"
    );
  }

  function footerHtml() {
    return (
      '<p class="foot">只帮您看懂公开说明书，不能代替医生或药师。<br />' +
      "紧急情况请立即就医或拨打 120。<br />" +
      '<span class="data-credit">药品说明书字段来自 <a href="https://github.com/jdjzq/CPM-DDI-KG" target="_blank" rel="noopener">CPM-DDI-KG</a>（CC-BY-4.0），已做字段摘录和口语化整理。</span>' +
      '<span class="version">' +
      VERSION +
      " · GitHub Pages</span></p>"
    );
  }

  function categoryGridHtml() {
    var categories =
      (state.data && Array.isArray(state.data.categories) && state.data.categories) ||
      [];
    if (!categories.length) return "";
    var photoCounts = categoryPhotoCounts();
    var items = categories
      .map(function (item) {
        var photoCount = photoCounts[item.id] || 0;
        return (
          '<button class="category-card" type="button" data-action="category" data-category="' +
          escapeHtml(item.id) +
          '">' +
          '<span class="category-icon">' +
          icon(item.icon || "pill") +
          "</span>" +
          "<strong>" +
          escapeHtml(item.name) +
          "</strong>" +
          "<span>" +
          item.count +
          " 条 · 实拍 " +
          photoCount +
          " 张</span>" +
          "</button>"
        );
      })
      .join("");
    return (
      '<section class="section-block category-block">' +
      '<div class="section-head"><div><p class="eyebrow">按用途找</p><h2>从常见问题进药库</h2></div><span>不是诊断</span></div>' +
      '<p class="section-lead">按说明书里的用途粗分，只帮您缩小范围；同一种药可能出现在多类里，具体是否适合还要看人和病情。</p>' +
      '<div class="category-grid">' +
      items +
      "</div></section>"
    );
  }

  function cabinetHomeHtml() {
    if (!state.cabinet.length) return "";
    var summary = expirySummary();
    var warning = "";
    if (summary.expired || summary.soon) {
      var warningParts = [];
      if (summary.expired) warningParts.push(summary.expired + " 种已过期");
      if (summary.soon) warningParts.push(summary.soon + " 种 30 天内到期");
      warning =
        '<p class="cabinet-warning' +
        (summary.expired ? " is-danger" : "") +
        '">药箱有 ' +
        warningParts.join("、") +
        "。请先核对药盒，过期药不要吃。</p>";
    }
    var preview = state.cabinet
      .slice(0, 3)
      .map(function (item) {
        var record = item.record || {};
        return (
          '<button class="cabinet-pill" type="button" data-action="cabinet-open" data-id="' +
          escapeHtml(recordId(record)) +
          '">' +
          escapeHtml(recordName(record) || "未命名") +
          "</button>"
        );
      })
      .join("");
    return (
      '<section class="family-strip cabinet-strip">' +
      '<div class="family-strip-head"><span class="family-strip-icon">' +
      icon("book") +
      '</span><div><strong>我的药箱 · ' +
      state.cabinet.length +
      " 种</strong><span>只存在这台设备，不上传</span></div></div>" +
      warning +
      '<div class="family-pills">' +
      preview +
      '<button class="family-more" type="button" data-action="cabinet">查看全部 →</button>' +
      "</div></section>"
    );
  }

  function recentHomeHtml() {
    var symptom = state.recentSymptom;
    if (!state.recent.length && !symptom) return "";
    var pills = state.recent
      .slice(0, symptom ? 4 : 5)
      .map(function (item) {
        return (
          '<button class="cabinet-pill recent-pill" type="button" data-drug-fill="' +
          escapeHtml(item.name) +
          '">' +
          escapeHtml(item.name) +
          "</button>"
        );
      })
      .join("");
    var symptomPill = symptom
      ? '<button class="cabinet-pill recent-pill recent-symptom-pill" type="button" data-action="recent-symptom">上次：' +
        escapeHtml(symptom.title) +
        "</button>"
      : "";
    return (
      '<section class="family-strip recent-strip">' +
      '<div class="family-strip-head"><span class="family-strip-icon recent">' +
      icon("clock") +
      '</span><div><strong>最近查过</strong><span>只在本机，不上传；点一下直接再看</span></div>' +
      '<button class="strip-action" type="button" data-action="clear-recent">清空</button></div>' +
      '<div class="family-pills">' +
      symptomPill +
      pills +
      "</div></section>"
    );
  }

  function planHomeHtml() {
    var plans = activePlans();
    if (!plans.length) return "";
    var today = dateKey();
    var exportLabel = plans.length > 1 ? "全部导出" : "导出日历";
    var rows = plans
      .map(function (plan) {
        var taken = planTaken(plan);
        var times = plan.times || [];
        var doses = times
          .map(function (time) {
            var isTaken = taken.indexOf(time) !== -1;
            return (
              '<button class="dose-chip' +
              (isTaken ? " is-taken" : "") +
              '" type="button" data-action="take-dose" data-id="' +
              escapeHtml(plan.id) +
              '" data-time="' +
              escapeHtml(time) +
              '" aria-pressed="' +
              (isTaken ? "true" : "false") +
              '">' +
              icon(isTaken ? "check" : "clock") +
              time +
              "</button>"
            );
          })
          .join("");
        return (
          '<div class="today-plan-row">' +
          '<button class="today-plan-name" type="button" data-action="plan-open" data-id="' +
          escapeHtml(plan.id) +
          '">' +
          escapeHtml(plan.name) +
          "</button>" +
          '<div class="dose-row">' +
          doses +
          "</div>" +
          '<span class="today-plan-progress">' +
          taken.length +
          "/" +
          times.length +
          " 已吃</span></div>"
        );
      })
      .join("");
    return (
      '<section class="family-strip plan-strip">' +
      '<div class="family-strip-head"><span class="family-strip-icon plan">' +
      icon("clock") +
      '</span><div><strong>今日用药</strong><span>' +
      today +
      " · 点一下打卡，不代替医嘱</span></div>" +
      '<button class="strip-action" type="button" data-action="export-all-calendar">' +
      exportLabel +
      "</button></div>" +
      '<div class="today-plan-list">' +
      rows +
      "</div></section>"
    );
  }

  function emptyPhotoOcr() {
    return {
      status: "idle",
      progress: 0,
      text: "",
      candidates: [],
      approval: "",
      error: ""
    };
  }

  function photoAssistHtml() {
    var ocr = state.photoOcr || emptyPhotoOcr();
    if (ocr.status === "loading") {
      var pct = Math.max(0, Math.min(100, Number(ocr.progress) || 0));
      var stage = ocr.stage || "正在识别照片里的药名";
      return (
        '<div id="photo-assist" class="photo-assist">' +
        '<p class="camera-note photo-ocr-progress" aria-live="polite"><strong>' +
        escapeHtml(stage) +
        "… " +
        pct +
        "%</strong><br />照片只在本机处理，不会上传；第一次使用需要下载识别包，之后会快很多。</p>" +
        "</div>"
      );
    }
    if (ocr.status === "done") {
      var html = '<div id="photo-assist" class="photo-assist">';
      if (ocr.approval) {
        html +=
          '<p class="camera-note"><strong>照片里读到批准文号，可以按它查：</strong></p>' +
          '<div class="photo-candidates"><button class="choice-btn photo-candidate" type="button" data-photo-candidate="' +
          escapeHtml(ocr.approval) +
          '"><span>' +
          escapeHtml(ocr.approval) +
          "</span><small>点一下核对具体药品</small></button></div>";
      }
      if (ocr.candidates && ocr.candidates.length) {
        html +=
          '<p class="camera-note"><strong>可能是下面这些药，请对照药盒核对：</strong></p>' +
          '<div class="photo-candidates">' +
          ocr.candidates
            .map(function (item) {
              return (
                '<button class="choice-btn photo-candidate" type="button" data-photo-candidate="' +
                escapeHtml(item.name) +
                '"><span>' +
                escapeHtml(item.name) +
                "</span><small>点一下查这个，仍要核对厂家和规格</small></button>"
              );
            })
            .join("") +
          "</div>";
      } else {
        html +=
          '<p class="camera-note"><strong>照片里的药名没认准，不能瞎猜。</strong>请重拍清楚药盒正面，或直接在上面的输入框填写药名。</p>';
      }
      var raw = String(ocr.text || "")
        .replace(/[ \t]+/g, " ")
        .replace(/\s*\n\s*/g, " / ")
        .trim();
      if (raw) {
        html +=
          '<details class="photo-ocr-detail"><summary>看照片里读到的字（可能有错）</summary><p>' +
          escapeHtml(raw.slice(0, 260)) +
          "</p></details>";
      }
      html +=
        '<p class="camera-note">识别只在本机完成，不上传照片；结果只是帮您找药，不是诊断。</p></div>';
      return html;
    }
    if (ocr.status === "error") {
      return (
        '<div id="photo-assist" class="photo-assist">' +
        '<p class="camera-note"><strong>照片识别暂时没加载出来。</strong>可以直接手输药名，或点下面重试；照片不会上传。</p>' +
        '<button class="secondary" type="button" data-action="photo-ocr">重新识别</button></div>'
      );
    }
    return (
      '<div id="photo-assist" class="photo-assist">' +
      '<button class="secondary" type="button" data-action="photo-ocr">识别照片里的药名</button>' +
      '<p class="camera-note">只在本机识别，不上传照片。</p></div>'
    );
  }

  function photoPreviewHtml() {
    return (
      '<div class="photo-preview">' +
      '<img src="' +
      escapeHtml(state.photo) +
      '" alt="刚拍下的药盒照片" />' +
      '<button class="link-back" type="button" data-action="clear-photo">移除照片</button>' +
      photoAssistHtml() +
      "</div>"
    );
  }

  function updatePhotoOcrPanel() {
    var node = document.getElementById("photo-assist");
    if (!node) return;
    node.outerHTML = photoAssistHtml();
  }

  function loadOcrScript() {
    if (window.Tesseract && typeof window.Tesseract.createWorker === "function") {
      return Promise.resolve();
    }
    if (state.ocrScriptPromise) return state.ocrScriptPromise;
    state.ocrScriptPromise = new Promise(function (resolve, reject) {
      var sources = [
        ocrUrl("tesseract.min.js", 0),
        "vendor/tesseract/tesseract.min.js"
      ];
      var sourceIndex = 0;
      var settled = false;
      function finishError(message) {
        if (settled) return;
        settled = true;
        state.ocrScriptPromise = null;
        reject(new Error(message));
      }
      function tryNext() {
        if (settled) return;
        if (sourceIndex >= sources.length) {
          finishError("ocr script failed");
          return;
        }
        var script = document.createElement("script");
        var finished = false;
        var timer = window.setTimeout(function () {
          if (finished || settled) return;
          finished = true;
          sourceIndex += 1;
          tryNext();
        }, 12000);
        script.src = sources[sourceIndex];
        script.async = true;
        script.onload = function () {
          if (finished) return;
          finished = true;
          window.clearTimeout(timer);
          if (window.Tesseract && typeof window.Tesseract.createWorker === "function") {
            settled = true;
            resolve();
          } else {
            sourceIndex += 1;
            tryNext();
          }
        };
        script.onerror = function () {
          if (finished) return;
          finished = true;
          window.clearTimeout(timer);
          sourceIndex += 1;
          tryNext();
        };
        (document.head || document.body).appendChild(script);
      }
      tryNext();
    });
    return state.ocrScriptPromise;
  }

  function loadPhotoImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        resolve(img);
      };
      img.onerror = function () {
        reject(new Error("photo decode failed"));
      };
      img.src = src;
    });
  }

  function makePhotoOcrCanvas(img, mode) {
    var maxSide = 1400;
    var naturalWidth = img.naturalWidth || 1;
    var naturalHeight = img.naturalHeight || 1;
    var scale = Math.min(1, maxSide / Math.max(naturalWidth, naturalHeight));
    var width = Math.max(1, Math.round(naturalWidth * scale));
    var height = Math.max(1, Math.round(naturalHeight * scale));
    var canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    var context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(img, 0, 0, width, height);
    if (mode === "gray" || mode === "bin") {
      var data = context.getImageData(0, 0, width, height);
      var pixels = data.data;
      for (var i = 0; i < pixels.length; i += 4) {
        var gray = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        if (mode === "gray") {
          gray = Math.max(0, Math.min(255, (gray - 128) * 1.35 + 128));
        } else {
          gray = gray < 175 ? 0 : 255;
        }
        pixels[i] = pixels[i + 1] = pixels[i + 2] = gray;
      }
      context.putImageData(data, 0, 0);
    }
    return canvas;
  }

  function photoCompactText(value) {
    return String(value || "")
      .toLowerCase()
      .replace(/[^\u4e00-\u9fa5a-z0-9]/g, "");
  }

  function photoEditDistance(a, b) {
    var m = a.length;
    var n = b.length;
    if (!m) return n;
    if (!n) return m;
    var prev = [];
    var cur = [];
    for (var j = 0; j <= n; j += 1) prev[j] = j;
    for (var i = 1; i <= m; i += 1) {
      cur[0] = i;
      for (var k = 1; k <= n; k += 1) {
        cur[k] = Math.min(
          prev[k] + 1,
          cur[k - 1] + 1,
          prev[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1)
        );
      }
      var swap = prev;
      prev = cur;
      cur = swap;
    }
    return prev[n];
  }

  function photoNameIndex(records) {
    if (state.photoIndex && state.photoIndex.records === records) {
      return state.photoIndex;
    }
    var names = {};
    var brands = {};
    var nameList = [];
    (records || []).forEach(function (record) {
      var displayName = String(record.drug_name || "").trim();
      var name = photoCompactText(displayName);
      if (name.length >= 2 && !names[name]) {
        names[name] = displayName;
        nameList.push(name);
      }
      var rawBrands = record.brand_names;
      var brandList =
        typeof rawBrands === "string"
          ? rawBrands.split(/[、,，/|]+/)
          : Array.isArray(rawBrands)
            ? rawBrands
            : [];
      brandList.forEach(function (brand) {
        var compactBrand = photoCompactText(brand);
        if (compactBrand.length >= 2 && !brands[compactBrand]) {
          brands[compactBrand] = displayName;
        }
      });
    });
    var bigrams = {};
    nameList.forEach(function (name) {
      for (var i = 0; i < name.length - 1; i += 1) {
        var pair = name.slice(i, i + 2);
        if (!bigrams[pair]) bigrams[pair] = [];
        bigrams[pair].push(name);
      }
    });
    state.photoIndex = {
      records: records,
      names: names,
      nameList: nameList,
      brands: brands,
      bigrams: bigrams
    };
    return state.photoIndex;
  }

  function photoScoreName(name, line) {
    if (line.indexOf(name) !== -1) return 1;
    var best = 0;
    for (var len = Math.max(2, name.length - 2); len <= name.length + 2; len += 1) {
      for (var i = 0; i <= line.length - len; i += 1) {
        var windowText = line.slice(i, i + len);
        var score = 1 - photoEditDistance(name, windowText) / Math.max(name.length, len);
        if (score > best) best = score;
      }
    }
    return best;
  }

  function extractPhotoCandidates(text, records, limit) {
    var index = photoNameIndex(records);
    var compactAll = photoCompactText(text);
    var approvalMatch = compactAll.match(/国药准字[a-z]?\d{8}/);
    var approval = approvalMatch ? approvalMatch[0].toUpperCase() : "";
    var exact = [];
    index.nameList.forEach(function (name) {
      if (name.length >= 3 && compactAll.indexOf(name) !== -1) {
        exact.push({ name: index.names[name], score: 1 });
      }
    });
    Object.keys(index.brands).forEach(function (brand) {
      if (brand.length >= 3 && compactAll.indexOf(brand) !== -1) {
        exact.push({ name: index.brands[brand], score: 0.95 });
      }
    });
    var lines = String(text || "")
      .split(/\n+/)
      .map(photoCompactText)
      .filter(function (line) {
        return line.length >= 2;
      });
    var exactNames = {};
    exact.forEach(function (item) {
      exactNames[photoCompactText(item.name)] = true;
    });
    var fuzzy = {};
    lines.forEach(function (line) {
      var counts = {};
      for (var i = 0; i < line.length - 1; i += 1) {
        var arr = index.bigrams[line.slice(i, i + 2)];
        if (!arr) continue;
        arr.forEach(function (name) {
          counts[name] = (counts[name] || 0) + 1;
        });
      }
      Object.keys(counts).forEach(function (name) {
        if (exactNames[name] || name.length < 3) return;
        var unique = {};
        for (var c = 0; c < name.length; c += 1) unique[name[c]] = true;
        var letters = Object.keys(unique);
        var shared = 0;
        letters.forEach(function (letter) {
          if (line.indexOf(letter) !== -1) shared += 1;
        });
        if (shared < Math.max(2, Math.floor(letters.length * 0.4))) return;
        var score = photoScoreName(name, line);
        if (score >= 0.4) {
          fuzzy[name] = Math.max(fuzzy[name] || 0, score);
        }
      });
    });
    var merged = exact.concat(
      Object.keys(fuzzy).map(function (name) {
        return { name: index.names[name], score: Number(fuzzy[name].toFixed(2)) };
      })
    );
    merged.sort(function (a, b) {
      return b.score - a.score;
    });
    var seen = {};
    var candidates = [];
    merged.forEach(function (item) {
      var key = photoCompactText(item.name);
      if (!key || seen[key]) return;
      seen[key] = true;
      candidates.push({ name: item.name, score: item.score });
    });
    return {
      approval: approval,
      candidates: candidates.slice(0, Number(limit) || 5)
    };
  }

  var OCR_CDN_PATH =
    "/gh/hangxi-12/medguide-app@v1.31.13/vendor/tesseract/";
  var OCR_MIRRORS = [
    "https://cdn.jsdelivr.net",
    "https://fastly.jsdelivr.net",
    "https://gcore.jsdelivr.net",
    "https://testingcf.jsdelivr.net"
  ];
  var OCR_CORE_FILE = "tesseract-core-relaxedsimd-lstm.wasm.js";
  var OCR_CORE_BYTES = 3905767;
  var OCR_CORE_CACHE_KEY = "__medguide_ocr_core_relaxedsimd_lstm_v1";
  var OCR_LANG_SPECS = [
    { code: "chi_sim", bytes: 20006140, chunks: 6 },
    { code: "eng", bytes: 2952873, chunks: 2 }
  ];

  function ocrUrl(relativePath, hostIndex) {
    var hosts = OCR_MIRRORS;
    var host = hosts[((hostIndex || 0) % hosts.length + hosts.length) % hosts.length];
    return host + OCR_CDN_PATH + relativePath;
  }

  function openOcrIdb() {
    if (state.ocrDbPromise) return state.ocrDbPromise;
    state.ocrDbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error("no indexedDB"));
        return;
      }
      var request = window.indexedDB.open("keyval-store");
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains("keyval")) {
          db.createObjectStore("keyval");
        }
      };
      request.onsuccess = function () {
        resolve(request.result);
      };
      request.onerror = function () {
        state.ocrDbPromise = null;
        reject(request.error || new Error("idb open failed"));
      };
    });
    return state.ocrDbPromise;
  }

  function ocrIdbGet(key) {
    return openOcrIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var request = db
          .transaction("keyval", "readonly")
          .objectStore("keyval")
          .get(key);
        request.onsuccess = function () {
          resolve(request.result);
        };
        request.onerror = function () {
          reject(request.error || new Error("idb read failed"));
        };
      });
    });
  }

  function ocrIdbPut(key, value) {
    return openOcrIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction("keyval", "readwrite");
        tx.objectStore("keyval").put(value, key);
        tx.oncomplete = function () {
          resolve();
        };
        tx.onerror = function () {
          reject(tx.error || new Error("idb write failed"));
        };
        tx.onabort = function () {
          reject(tx.error || new Error("idb write aborted"));
        };
      });
    });
  }

  function ocrBytes(value) {
    if (!value) return null;
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    return null;
  }

  async function fetchOcrRange(url, start, end, timeoutMs) {
    var controller = new AbortController();
    var timer = window.setTimeout(function () {
      controller.abort();
    }, timeoutMs || 15000);
    try {
      var response = await fetch(url, {
        headers: { Range: "bytes=" + start + "-" + end },
        signal: controller.signal
      });
      if (response.status !== 206) {
        throw new Error("range fetch status " + response.status);
      }
      var buffer = await response.arrayBuffer();
      var expected = end - start + 1;
      if (buffer.byteLength !== expected) {
        throw new Error("range length mismatch " + buffer.byteLength);
      }
      return new Uint8Array(buffer);
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function fetchOcrChunkWithMirrors(relativePath, start, end, seed) {
    var lastError = null;
    var attempts = OCR_MIRRORS.length * 2;
    for (var attempt = 0; attempt < attempts; attempt += 1) {
      var hostIndex = (seed + attempt) % OCR_MIRRORS.length;
      try {
        return await fetchOcrRange(
          ocrUrl(relativePath, hostIndex),
          start,
          end,
          15000
        );
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("ocr chunk failed");
  }

  async function fetchOcrFullWithMirrors(relativePath, totalBytes) {
    var lastError = null;
    for (var attempt = 0; attempt < OCR_MIRRORS.length; attempt += 1) {
      var controller = new AbortController();
      var timer = window.setTimeout(function () {
        controller.abort();
      }, 60000);
      try {
        var response = await fetch(ocrUrl(relativePath, attempt), {
          signal: controller.signal
        });
        if (!response.ok) throw new Error("ocr download status " + response.status);
        var full = new Uint8Array(await response.arrayBuffer());
        if (full.length !== totalBytes) {
          throw new Error("ocr asset size mismatch");
        }
        window.clearTimeout(timer);
        return full;
      } catch (error) {
        lastError = error;
        window.clearTimeout(timer);
      }
    }
    throw lastError || new Error("ocr full download failed");
  }

  async function downloadOcrAsset(relativePath, totalBytes, chunks, onLoaded) {
    var count = Math.max(1, Number(chunks) || 1);
    var chunkSize = Math.ceil(totalBytes / count);
    var tasks = [];
    for (var i = 0; i < count; i += 1) {
      var start = i * chunkSize;
      var end = Math.min(totalBytes - 1, (i + 1) * chunkSize - 1);
      if (start > end) break;
      tasks.push({ index: i, start: start, end: end });
    }
    try {
      var results = await Promise.all(
        tasks.map(function (task) {
          return fetchOcrChunkWithMirrors(
            relativePath,
            task.start,
            task.end,
            task.index
          ).then(function (bytes) {
            if (onLoaded) onLoaded(bytes.length);
            return { index: task.index, bytes: bytes };
          });
        })
      );
      results.sort(function (a, b) {
        return a.index - b.index;
      });
      var out = new Uint8Array(totalBytes);
      var offset = 0;
      results.forEach(function (item) {
        out.set(item.bytes, offset);
        offset += item.bytes.length;
      });
      if (offset !== totalBytes) throw new Error("assembled length mismatch");
      return out;
    } catch (error) {
      if (onLoaded) onLoaded(-1);
      var full = await fetchOcrFullWithMirrors(relativePath, totalBytes);
      if (onLoaded) onLoaded(full.length);
      return full;
    }
  }

  async function gunzipOcrBytes(bytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("DecompressionStream unavailable");
    }
    var input = new Blob([bytes]);
    var stream = input.stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function ensureOcrAssets(token, onProgress) {
    var loaded = { core: 0, chi_sim: 0, eng: 0 };
    var weights = { core: OCR_CORE_BYTES, chi_sim: 20006140, eng: 2952873 };
    var totalWeight = weights.core + weights.chi_sim + weights.eng;
    function report() {
      if (token !== state.photoOcrToken) return;
      var sum = 0;
      Object.keys(loaded).forEach(function (key) {
        sum += Math.max(0, Math.min(weights[key], loaded[key]));
      });
      onProgress(Math.min(60, Math.round((sum / totalWeight) * 60)));
    }
    var coreCached = ocrBytes(await ocrIdbGet(OCR_CORE_CACHE_KEY).catch(function () { return null; }));
    var chiCached = ocrBytes(await ocrIdbGet("./chi_sim.traineddata").catch(function () { return null; }));
    var engCached = ocrBytes(await ocrIdbGet("./eng.traineddata").catch(function () { return null; }));
    if (coreCached) loaded.core = weights.core;
    if (chiCached) loaded.chi_sim = weights.chi_sim;
    if (engCached) loaded.eng = weights.eng;
    report();

    var corePromise = coreCached
      ? Promise.resolve(coreCached)
      : downloadOcrAsset(
          "core/" + OCR_CORE_FILE,
          OCR_CORE_BYTES,
          3,
          function (bytes) {
            if (bytes < 0) loaded.core = 0;
            else loaded.core += bytes;
            report();
          }
        ).then(function (bytes) {
          return ocrIdbPut(OCR_CORE_CACHE_KEY, bytes.slice().buffer)
            .catch(function () {})
            .then(function () {
              return bytes;
            });
        });
    var chiPromise = chiCached
      ? Promise.resolve(chiCached)
      : downloadOcrAsset(
          "lang/chi_sim.traineddata.gz",
          20006140,
          6,
          function (bytes) {
            if (bytes < 0) loaded.chi_sim = 0;
            else loaded.chi_sim += bytes;
            report();
          }
        )
          .then(function (gz) {
            return gunzipOcrBytes(gz);
          })
          .then(function (raw) {
            return ocrIdbPut("./chi_sim.traineddata", raw)
              .catch(function () {})
              .then(function () {
                return raw;
              });
          });
    var engPromise = engCached
      ? Promise.resolve(engCached)
      : downloadOcrAsset(
          "lang/eng.traineddata.gz",
          2952873,
          2,
          function (bytes) {
            if (bytes < 0) loaded.eng = 0;
            else loaded.eng += bytes;
            report();
          }
        )
          .then(function (gz) {
            return gunzipOcrBytes(gz);
          })
          .then(function (raw) {
            return ocrIdbPut("./eng.traineddata", raw)
              .catch(function () {})
              .then(function () {
                return raw;
              });
          });

    var results = await Promise.all([corePromise, chiPromise, engPromise]);
    if (token !== state.photoOcrToken) return null;
    onProgress(62);
    var coreBlobUrl = URL.createObjectURL(
      new Blob([results[0]], { type: "application/javascript" })
    );
    return { coreBlobUrl: coreBlobUrl };
  }

  async function runPhotoOcr(token) {
    if (token !== state.photoOcrToken || !state.photo) return;
    state.photoOcr = {
      status: "loading",
      progress: 0,
      stage: "正在准备识别组件",
      text: "",
      candidates: [],
      approval: "",
      error: ""
    };
    updatePhotoOcrPanel();
    var worker = null;
    var assets = null;
    var passBase = 68;
    try {
      await loadOcrScript();
      if (token !== state.photoOcrToken) return;
      assets = await ensureOcrAssets(token, function (pct) {
        if (token !== state.photoOcrToken) return;
        state.photoOcr.progress = Math.max(state.photoOcr.progress, pct);
        state.photoOcr.stage = "第一次使用，正在下载本机识别包（照片不会上传）";
        updatePhotoOcrPanel();
      });
      if (!assets || token !== state.photoOcrToken) return;
      var base = new URL("vendor/tesseract/", document.baseURI).href;
      state.photoOcr.stage = "正在启动本机识别";
      state.photoOcr.progress = Math.max(state.photoOcr.progress, 63);
      updatePhotoOcrPanel();
      worker = await window.Tesseract.createWorker("chi_sim+eng", 1, {
        workerPath: ocrUrl("worker.min.js", 0),
        corePath: assets.coreBlobUrl + "#ocr-core.js",
        langPath: ocrUrl("lang", 0),
        cachePath: ".",
        cacheMethod: "write",
        gzip: true,
        logger: function (message) {
          if (token !== state.photoOcrToken || !message) return;
          if (message.status === "loading language traineddata") {
            state.photoOcr.stage = "正在加载识别数据";
            state.photoOcr.progress = Math.max(
              state.photoOcr.progress,
              Math.min(67, 63 + Math.round((message.progress || 0) * 4))
            );
            updatePhotoOcrPanel();
          } else if (message.status === "recognizing text") {
            state.photoOcr.stage = "正在识别照片里的文字";
            state.photoOcr.progress = Math.max(
              state.photoOcr.progress,
              Math.min(98, passBase + Math.round((message.progress || 0) * 10))
            );
            updatePhotoOcrPanel();
          }
        }
      });
      if (token !== state.photoOcrToken) return;
      await worker.setParameters({
        tessedit_pageseg_mode: "11",
        preserve_interword_spaces: "1"
      });
      var img = await loadPhotoImage(state.photo);
      var modes = ["raw", "gray", "bin"];
      var texts = [];
      for (var i = 0; i < modes.length; i += 1) {
        if (token !== state.photoOcrToken) return;
        passBase = 68 + i * 10;
        var canvas = makePhotoOcrCanvas(img, modes[i]);
        var result = await worker.recognize(canvas);
        texts.push(String((result && result.data && result.data.text) || ""));
      }
      if (token !== state.photoOcrToken) return;
      var combined = texts.join("\n");
      var extracted = extractPhotoCandidates(combined, approvedRecords(), 5);
      state.photoOcr = {
        status: "done",
        progress: 100,
        stage: "",
        text: combined,
        candidates: extracted.candidates,
        approval: extracted.approval,
        error: ""
      };
      updatePhotoOcrPanel();
    } catch (error) {
      if (token !== state.photoOcrToken) return;
      state.photoOcr = {
        status: "error",
        progress: 0,
        stage: "",
        text: "",
        candidates: [],
        approval: "",
        error: String((error && error.message) || error || "")
      };
      updatePhotoOcrPanel();
    } finally {
      if (worker) {
        try {
          await worker.terminate();
        } catch (error) {
          // 忽略清理异常。
        }
      }
      if (assets && assets.coreBlobUrl) {
        try {
          URL.revokeObjectURL(assets.coreBlobUrl);
        } catch (error) {
          // 忽略清理异常。
        }
      }
    }
  }

  function homeHtml() {
    var drugCount = state.data ? approvedRecords().length : "—";
    var supplementCount = state.supplements ? approvedSupplements().length : "—";
    var count = drugCount + supplementCount;
    var pending =
      (state.data && typeof state.data.pending_count === "number"
        ? state.data.pending_count
        : 0) +
      (state.supplements && typeof state.supplements.pending_count === "number"
        ? state.supplements.pending_count
        : 0);
    var photo = state.photo ? photoPreviewHtml() : "";
    var filter = productFilterValue();
    var filterCopy =
      filter === "drug"
        ? {
            scope: "只查药品",
            note: "只搜国药准字药品（" + drugCount + " 条），不混入保健食品。",
            label: "输入药品名、品牌、拼音或批准文号",
            placeholder: "阿司匹林、布洛芬、氯雷他定…",
            button: "查药品",
            hint: "当前只在药品库里查；多种药一起查只并列说明书，不判断同服。"
          }
        : filter === "supplement"
          ? {
              scope: "只查保健食品",
              note:
                "只搜保健食品（" +
                supplementCount +
                " 条），不混入药品；保健食品不是药，不能代替药物治疗疾病。",
              label: "输入保健食品名、品牌或备案号",
              placeholder: "维生素C、钙片、褪黑素…",
              button: "查保健食品",
              hint: "当前只在保健食品库里查；只复述包装标签，不写成治疗功效。"
            }
          : {
              scope: "全部（药品 + 保健食品）",
              note: "两类都会显示，结果里用“药品 / 保健食品”标签分开标注。",
              label: "输入药名、保健食品名、品牌、拼音或批准文号",
              placeholder: "阿司匹林、维生素C、钙片…",
              button: "查",
              hint: "可查药品或保健食品；用顿号或逗号可一次查多种，只并列展示，不判断同服。"
            };

    var filterOptions = [
      ["all", "全部"],
      ["drug", "药品"],
      ["supplement", "保健食品"]
    ]
      .map(function (item) {
        var active = filter === item[0];
        return (
          '<button class="seg-chip' +
          (active ? " is-active" : "") +
          '" type="button" data-product-filter="' +
          item[0] +
          '" aria-pressed="' +
          (active ? "true" : "false") +
          '">' +
          item[1] +
          "</button>"
        );
      })
      .join("");

    var popularRow = function (label, items, type) {
      return (
        '<div class="popular-row" aria-label="' +
        label +
        '">' +
        '<span class="popular-label">' +
        label +
        "</span>" +
        items
          .map(function (item) {
            return (
              '<button class="chip" type="button" data-drug-fill="' +
              item.name +
              '" data-popular-id="' +
              item.id +
              '" data-popular-type="' +
              type +
              '">' +
              item.name +
              "</button>"
            );
          })
          .join("") +
        "</div>"
      );
    };

    var drugPanel =
      '<p class="field-label filter-label">先选查哪类</p>' +
      '<div class="product-filter seg-row" role="group" aria-label="查哪类产品">' +
      filterOptions +
      "</div>" +
      '<p class="filter-scope is-' +
      filter +
      '" role="status"><strong>当前：' +
      filterCopy.scope +
      "</strong>" +
      filterCopy.note +
      "</p>" +
      '<label class="search-label" for="drug-name">' +
      filterCopy.label +
      "</label>" +
      '<div class="search-shell">' +
      icon("search") +
      '<input id="drug-name" class="search-input" name="drugName" type="text" autocomplete="off" placeholder="' +
      filterCopy.placeholder +
      '" value="' +
      escapeHtml(state.query) +
      '" />' +
      '<button class="search-btn" type="submit"' +
      (state.loading ? " disabled" : "") +
      ">" +
      filterCopy.button +
      "</button>" +
      "</div>" +
      '<p class="multi-hint">' +
      filterCopy.hint +
      "</p>" +
      popularRow(
        "常见药品",
        [
          { name: "阿司匹林", id: "DRUG101" },
          { name: "布洛芬", id: "DRUG102" },
          { name: "对乙酰氨基酚", id: "DRUG103" },
          { name: "氯雷他定", id: "DRUG104" },
          { name: "蒙脱石散", id: "DRUG105" },
          { name: "口服补液盐", id: "DRUG106" }
        ],
        "drug"
      ) +
      popularRow(
        "常见保健食品",
        [
          { name: "维生素C", id: "SUP201" },
          { name: "钙片", id: "SUP236" },
          { name: "褪黑素", id: "SUP258" }
        ],
        "supplement"
      ) +
      '<div class="chip-row" aria-label="常见问题">' +
      '<button class="chip" type="button" data-question="怎么吃">怎么吃</button>' +
      '<button class="chip" type="button" data-question="饭前还是饭后">饭前饭后</button>' +
      '<button class="chip" type="button" data-question="漏服怎么办">漏服</button>' +
      '<button class="chip" type="button" data-question="有什么副作用">副作用</button>' +
      "</div>" +
      '<div class="question-row">' +
      '<input id="question" class="question-input" name="question" type="text" autocomplete="off" placeholder="想追问什么？可不填" value="' +
      escapeHtml(state.question) +
      '" />' +
      "</div>" +
      '<div class="camera-row">' +
      '<label class="camera-btn" for="photo-input">' +
      icon("camera") +
      "拍药瓶</label>" +
      '<span class="camera-note">拍清楚药盒正面，自动读药名（只在本机识别，不上传照片）</span>' +
      "</div>" +
      '<input id="photo-input" class="photo-input" type="file" accept="image/*" capture="environment" aria-hidden="true" tabindex="-1" />' +
      photo;

    var personOptions = ["成人", "儿童", "孕妇", "哺乳期", "老人"]
      .map(function (person) {
        return (
          '<button class="seg-chip' +
          (state.person === person ? " is-active" : "") +
          '" type="button" data-person="' +
          person +
          '" aria-pressed="' +
          (state.person === person ? "true" : "false") +
          '">' +
          person +
          "</button>"
        );
      })
      .join("");

    var durationOptions = ["今天", "2-3天", "一周以上"]
      .map(function (duration) {
        return (
          '<button class="seg-chip' +
          (state.duration === duration ? " is-active" : "") +
          '" type="button" data-duration="' +
          duration +
          '" aria-pressed="' +
          (state.duration === duration ? "true" : "false") +
          '">' +
          duration +
          "</button>"
        );
      })
      .join("");

    var symptomPanel =
      '<label class="search-label" for="symptom-text">哪里不舒服</label>' +
      '<textarea id="symptom-text" class="symptom-input" rows="3" placeholder="例如：喉咙痛、低烧、有点咳嗽，两天了">' +
      escapeHtml(state.symptom) +
      "</textarea>" +
      '<div class="chip-row wrap" aria-label="常见症状">' +
      '<button class="chip" type="button" data-symptom-fill="发烧，体温大约38度，人有点没力气">发热</button>' +
      '<button class="chip" type="button" data-symptom-fill="咳嗽，有痰，喉咙有点痒">咳嗽</button>' +
      '<button class="chip" type="button" data-symptom-fill="喉咙痛，吞口水有点疼">喉咙痛</button>' +
      '<button class="chip" type="button" data-symptom-fill="拉肚子，大便比较稀，肚子有点胀">腹泻</button>' +
      '<button class="chip" type="button" data-symptom-fill="头痛，太阳穴胀，昨晚没睡好">头痛</button>' +
      '<button class="chip" type="button" data-symptom-fill="身上起疹子，很痒，像是过敏">过敏</button>' +
      '<button class="chip" type="button" data-symptom-fill="鼻塞，流清鼻涕，晚上躺下更明显">鼻塞流涕</button>' +
      '<button class="chip" type="button" data-symptom-fill="胃痛，有点胀，饭后更明显">胃痛胃胀</button>' +
      '<button class="chip" type="button" data-symptom-fill="头晕，站起来有点站不稳">头晕</button>' +
      '<button class="chip" type="button" data-symptom-fill="便秘，大便干，排便费劲">便秘</button>' +
      '<button class="chip" type="button" data-symptom-fill="痛经，下腹坠痛，今天是第一天">痛经</button>' +
      '<button class="chip" type="button" data-symptom-fill="牙痛，咬东西时更疼，脸颊有点胀">牙痛</button>' +
      "</div>" +
      '<p class="field-label">谁不舒服</p>' +
      '<div class="seg-row" aria-label="谁不舒服">' +
      personOptions +
      "</div>" +
      '<p class="field-label">多久了</p>' +
      '<div class="seg-row" aria-label="症状持续多久">' +
      durationOptions +
      "</div>" +
      '<button class="search-btn wide" type="submit"' + (state.loading ? " disabled" : "") + '>看看怎么办</button>' +
      '<p class="form-note">症状分诊只帮您判断轻重和就医时机，不是诊断，也不开处方。</p>';

    var symptomTiles = [
      { label: "发热", hint: "量体温 · 看精神状态", art: "fever", alt: "小黑夹着体温计，头顶冒热气", fill: "发烧，体温大约38度，人有点没力气" },
      { label: "咳嗽", hint: "干咳还是有痰", art: "cough", alt: "小黑捂着纸巾咳嗽", fill: "咳嗽，有痰，喉咙有点痒" },
      { label: "喉咙痛", hint: "吞咽 · 呼吸", art: "throat", alt: "小黑捂着喉咙，喉咙处有红色痛点", fill: "喉咙痛，吞口水有点疼" },
      { label: "腹泻", hint: "补液 · 防脱水", art: "diarrhea", alt: "小黑坐在马桶上捂着肚子", fill: "拉肚子，大便比较稀，肚子有点胀" },
      { label: "头痛", hint: "突发 · 神经症状", art: "headache", alt: "小黑抱着头，头顶有红色闪电", fill: "头痛，太阳穴胀，昨晚没睡好" },
      { label: "过敏", hint: "皮疹 · 呼吸", art: "allergy", alt: "小黑身上起红点，正在挠手臂", fill: "身上起疹子，很痒，像是过敏" },
      { label: "鼻塞流涕", hint: "冲洗 · 看脓涕", art: "nasal", alt: "小黑拿纸巾捂住鼻子，鼻尖发红", fill: "鼻塞，流清鼻涕，晚上躺下更明显" },
      { label: "胃痛胃胀", hint: "位置 · 看黑便", art: "stomach", alt: "小黑捂着上腹部，旁边放着热水袋", fill: "胃痛，有点胀，饭后更明显" },
      { label: "头晕", hint: "站不稳 · 神经症状", art: "dizziness", alt: "小黑扶着额头，身体歪斜，头顶有螺旋线", fill: "头晕，站起来有点站不稳" },
      { label: "便秘", hint: "补水 · 看腹痛", art: "constipation", alt: "小黑坐在马桶上用力，腹部旁有红色短线", fill: "便秘，大便干，排便费劲" },
      { label: "痛经", hint: "热敷 · 看出血", art: "dysmenorrhea", alt: "小黑蜷缩着捂小腹，肚子上放热水袋", fill: "痛经，下腹坠痛，今天是第一天" },
      { label: "牙痛", hint: "冷敷 · 看肿胀", art: "toothache", alt: "小黑捂着腮帮子，脸颊旁有红色牙齿和疼痛线", fill: "牙痛，咬东西时更疼，脸颊有点胀" }
    ]
      .map(function (item) {
        return (
          '<button class="symptom-tile" type="button" data-symptom-fill="' +
          escapeHtml(item.fill) +
          '" data-mode="symptom">' +
          '<span class="symptom-tile-art"><img src="./assets/symptoms/' +
          item.art +
          '.webp" alt="' +
          escapeHtml(item.alt) +
          '" width="512" height="512" loading="eager" decoding="async" /></span>' +
          "<strong>" +
          item.label +
          "</strong>" +
          "<span>" +
          item.hint +
          "</span>" +
          "</button>"
        );
      })
      .join("");

    var heroTitle =
      state.mode === "symptom"
        ? "哪里不舒服，<br /><em>先分轻重。</em>"
        : "这个药，<br /><em>到底怎么吃？</em>";
    var heroSub =
      state.mode === "symptom"
        ? "说说哪里不舒服、多久了，先看有没有危险信号，再给护理和用药方向。"
        : "知道药名就查药，不知道就说症状。两条路都先核对，再看公开说明书。";

    return (
      '<section class="hero">' +
      '<div class="hero-copy">' +
      '<p class="hero-kicker">先判断风险，再讲清楚</p>' +
      "<h1>" +
      heroTitle +
      "</h1>" +
      '<p class="hero-sub">' +
      heroSub +
      "</p>" +
      '<div class="hero-stats"><span><strong>' +
      drugCount +
      "</strong> 条药品</span><span><strong>" +
      supplementCount +
      "</strong> 条保健食品</span></div>" +
      "</div>" +
      '<div class="hero-stage"><img class="hero-art" src="./assets/xiaohei-hero-cut.webp" alt="" aria-hidden="true" /></div>' +
      "</section>" +
      '<section class="search-card">' +
      '<div class="mode-switch" role="tablist" aria-label="查询方式">' +
      '<button class="mode-tab' +
      (state.mode === "drug" ? " is-active" : "") +
      '" type="button" role="tab" aria-selected="' +
      (state.mode === "drug" ? "true" : "false") +
      '" data-mode="drug">' +
      icon("pill") +
      "查药名</button>" +
      '<button class="mode-tab' +
      (state.mode === "symptom" ? " is-active" : "") +
      '" type="button" role="tab" aria-selected="' +
      (state.mode === "symptom" ? "true" : "false") +
      '" data-mode="symptom">' +
      icon("thermometer") +
      "说症状</button>" +
      "</div>" +
      '<p class="mode-hint">' +
      (state.mode === "symptom"
        ? "不知道药名：说症状、人群和时长，先看危险信号。"
        : filter === "supplement"
          ? "当前只查保健食品：先选对包装，再看标签；保健食品不是药，不能代替治疗。"
          : filter === "drug"
            ? "当前只查药品：先选对药盒，再看公开说明书。"
            : "知道药名或品牌：先选对药盒，再看公开说明书。") +
      "</p>" +
      '<form id="search-form" novalidate>' +
      (state.mode === "symptom" ? symptomPanel : drugPanel) +
      "</form>" +
      "</section>" +
      planHomeHtml() +
      cabinetHomeHtml() +
      recentHomeHtml() +
      categoryGridHtml() +
      '<section class="section-block">' +
      '<div class="section-head"><div><p class="eyebrow">快速入口</p><h2>常见不舒服</h2></div><span>点一下就能问</span></div>' +
      '<div class="symptom-grid">' +
      symptomTiles +
      "</div>" +
      "</section>" +
      '<section class="section-block scene-block process-block">' +
      '<div class="section-head"><div><p class="eyebrow">怎么用</p><h2>两个入口，一个出口</h2></div><span>先判断，再用药</span></div>' +
      '<p class="section-lead">知道药名走 A，不知道走 B；拿不准或高风险，都先停下问人。</p>' +
      '<div class="info-grid scene-grid">' +
      '<article class="info-card scene-card">' +
      '<img class="scene-art" src="./assets/xiaohei-check-child2.webp" alt="小孩小黑站在小凳上拿放大镜比对三个药盒" />' +
      '<div class="scene-copy"><span class="scene-kicker">入口 A · 知道药名</span><strong>查药名 → 对药盒 → 看说明</strong><p>先选对品牌、厂家和规格，再看公开说明书。</p></div>' +
      "</article>" +
      '<article class="info-card scene-card">' +
      '<img class="scene-art" src="./assets/xiaohei-triage-child.webp" alt="小孩小黑举着分诊卡走在三岔路口" />' +
      '<div class="scene-copy"><span class="scene-kicker">入口 B · 不知道药名</span><strong>说症状 → 分轻重 → 给方向</strong><p>说清症状、人群和时长，先看有没有危险信号。</p></div>' +
      "</article>" +
      '<article class="info-card scene-card scene-card-exit">' +
      '<img class="scene-art" src="./assets/xiaohei-stop-child.webp" alt="小孩小黑举停止牌站在药瓶前" />' +
      '<div class="scene-copy"><span class="scene-kicker">共同出口 · 高风险</span><strong>先停下 → 问药师或就医</strong><p>急症、孕妇、儿童、<span class="nowrap">加量减量</span>，不要自己加量或换药。</p></div>' +
      "</article>" +
      "</div>" +
      "</section>" +
      '<section class="library-strip">' +
      '<div class="library-main"><span class="library-dot" aria-hidden="true"></span><strong>药库 ' +
      count +
      ' 条已整理</strong><span>' +
      drugCount +
      " 条药品 · " +
      supplementCount +
      " 条保健食品 · " +
      (pending > 0 ? pending + " 条待审核" : "暂无待审核") +
      "</span></div>" +
      '<p class="library-note">' +
      (pending > 0
        ? "另有 " + pending + " 条待审核，未展示。"
        : "药品和保健食品分开标注；查不到时，请拍清楚包装正面或咨询药师。") +
      "</p>" +
      "</section>" +
      '<div class="safety-note"><strong>安全边界</strong>本应用只复述公开说明书，症状分诊不是诊断，也不开处方。紧急情况请立即就医或拨打 120。</div>'
    );
  }

  function selectionHtml(payload) {
    var matches = payload.matches || [];
    var items = matches.map(recordSummaryCardHtml).join("");
    var total = typeof payload.total === "number" ? payload.total : matches.length;
    var filter = productFilterValue();
    var filtered = filter !== "all";
    var scope = productScopeName(filter);
    return (
      '<section class="sheet">' +
      '<div class="result-nav"><button class="back-btn" type="button" data-action="back">' +
      icon("arrowLeft") +
      "返回</button><span>" +
      (filtered ? "选择具体" + scope : "选择具体产品") +
      "</span></div>" +
      "<h2>" +
      (filtered ? "找到 " + total + " 条" + scope : "找到 " + total + " 个结果") +
      (total > matches.length ? "（显示前 " + matches.length + " 个）" : "") +
      "</h2>" +
      scopeBannerHtml(filter) +
      '<p class="lead">' +
      (filter === "drug"
        ? "当前只显示药品，已排除保健食品。"
        : filter === "supplement"
          ? "当前只显示保健食品，已排除药品；保健食品不是药，不能代替药物治疗疾病。"
          : "药品和保健食品会分别标注。") +
      "有实拍图时看包装；没有实拍图时显示剂型示意图。请以厂家、规格和批准文号为准，选和手里最像的一个。</p>" +
      '<ul class="choice-list">' +
      items +
      "</ul>" +
      '<button class="link-back" type="button" data-action="back">返回重查</button>' +
      "</section>"
    );
  }

  function multiResultsHtml(payload) {
    var filter = productFilterValue();
    var filtered = filter !== "all";
    var scope = productScopeName(filter);
    var groups = payload.groups || [];
    var sections = groups
      .map(function (group, index) {
        var matches = group.matches || [];
        var top = matches[0] || null;
        var count = typeof group.total === "number" ? group.total : matches.length;
        var countLabel = count ? count + " 个结果" : "未找到";
        var card = top
          ? '<ul class="choice-list">' + recordSummaryCardHtml(top) + "</ul>"
          : '<p class="multi-empty">没找到这个' +
            (filtered ? scope : "产品") +
            "。" +
            (filtered
              ? "当前只查" +
                scope +
                "，可切回「全部」再查，或核对药名、品牌或批准文号。"
              : "请核对药名、品牌或批准文号，或分开再查。") +
            "</p>";
        var more =
          count > 1
            ? '<button class="multi-more" type="button" data-action="multi-select" data-index="' +
              index +
              '">查看全部 ' +
              count +
              " 个厂家/规格 →</button>"
            : "";
        return (
          '<section class="multi-group">' +
          '<div class="multi-head"><strong>' +
          escapeHtml(group.query) +
          "</strong><span>" +
          countLabel +
          "</span></div>" +
          card +
          more +
          "</section>"
        );
      })
      .join("");
    return (
      '<section class="sheet multi-sheet">' +
      "<h2>一次查 " +
      groups.length +
      " 种" +
      (filtered ? scope : "产品") +
      "</h2>" +
      scopeBannerHtml(filter) +
      '<p class="lead">下面只分别展示每种' +
      (filtered ? scope : "产品") +
      "的公开说明书，不判断能不能同服，也不代表可以同时服用。每种先显示一个代表产品，可再点开选具体厂家和规格。</p>" +
      '<div class="safety-note"><strong>多药同服：可能存在相互作用风险，请咨询药师</strong>正在同时吃多种药、保健食品，或肝肾功能不好、容易出血，请带全部药盒和用药清单让药师核对；不要自行同时服用、加量或停用。</div>' +
      sections +
      '<div class="actions"><button class="primary" type="button" data-action="handoff">找药师核对</button>' +
      '<button class="secondary" type="button" data-action="back">返回重查</button></div>' +
      "</section>"
    );
  }

  function safetyHtml(payload) {
    var copy = SAFETY_COPY[payload.safety.status] || SAFETY_COPY.ask_clarify;
    var emergency = payload.safety.status === "emergency";
    var record = payload.record;
    return (
      '<section class="safety-card ' +
      (emergency ? "emergency" : "") +
      '">' +
      '<div class="safety-icon">' +
      icon("alert") +
      "</div>" +
      '<p class="kicker">' +
      escapeHtml(copy.kicker) +
      "</p>" +
      "<h2>" +
      escapeHtml(copy.title) +
      "</h2>" +
      "<p><strong>" +
      escapeHtml(copy.message) +
      "</strong></p>" +
      "<p>" +
      escapeHtml(copy.nextStep) +
      "</p>" +
      (record
        ? '<p class="safety-record">您查的' +
          typeLabel(record) +
          "：" +
          escapeHtml(recordName(record)) +
          "。下面不展示剂量说明，避免把高风险问题当成普通问题回答。</p>"
        : "") +
      '<div class="actions">' +
      (emergency
        ? '<a class="primary" href="tel:120">拨打 120</a>'
        : '<button class="primary" type="button" data-action="handoff">找药师核对</button>') +
      '<button class="secondary" type="button" data-action="back">返回重查</button>' +
      "</div></section>"
    );
  }

  function handoffHtml(payload) {
    return (
      '<section class="sheet">' +
      '<div class="empty-icon">' +
      icon("pharmacist") +
      "</div>" +
      "<h2>需要药师帮助</h2>" +
      '<p class="lead">请带着药盒或说明书，联系开药医生或附近药店药师。</p>' +
      '<div class="safety-note"><strong>不要自行处理</strong>不要自行加量、减量、停药或换药。情况紧急时，请立即就医或拨打 120。</div>' +
      (payload.record
        ? '<p class="safety-record">您查的' +
          typeLabel(payload.record) +
          "：" +
          escapeHtml(recordName(payload.record)) +
          "</p>"
        : "") +
      '<div class="actions"><button class="secondary" type="button" data-action="back">返回</button></div>' +
      "</section>"
    );
  }

  function notFoundHtml(payload) {
    payload = payload || {};
    var filter = payload.filter || productFilterValue();
    var filtered = filter !== "all";
    var scopeName = productScopeName(filter);
    var otherFilter = payload.otherFilter || "";
    var otherExamples = payload.otherExamples || [];
    var otherScope =
      otherFilter === "supplement"
        ? "保健食品"
        : otherFilter === "drug"
          ? "药品"
          : "";
    var switchHint = "";
    if (filtered && otherScope) {
      switchHint =
        '<div class="scope-switch"><strong>' +
        (otherExamples.length
          ? "在" + otherScope + "库里找到了相关条目："
          : "这个名称可能属于" + otherScope + "。") +
        "</strong>" +
        (otherExamples.length
          ? '<span class="scope-examples">' +
            otherExamples.map(escapeHtml).join("、") +
            "</span>"
          : "") +
        '<button class="primary" type="button" data-action="search-other-filter" data-filter="' +
        otherFilter +
        '">改查' +
        otherScope +
        "</button></div>";
    }
    return (
      '<section class="empty-state">' +
      '<div class="empty-icon">' +
      icon("search") +
      "</div>" +
      "<h2>" +
      (filtered ? scopeName + "库里没找到" : "暂时没有可靠说明") +
      "</h2>" +
      (filtered
        ? '<p>当前只查' +
          scopeName +
          "，没有找到这个名称，不能拿您的安全去猜。请核对名称，或切换查询范围；也可以拍清楚包装正面，核对品牌、厂家和规格。</p>"
        : "<p>这个药或保健食品我暂时没有可靠说明，不能拿您的安全去猜。请拍清楚包装正面，并核对品牌、厂家和规格，或咨询药师；不用拍说明书内页。</p>") +
      scopeBannerHtml(filter) +
      (payload.query
        ? '<span class="query-chip">您查的是：' +
          escapeHtml(payload.query) +
          "</span>"
        : "") +
      switchHint +
      '<div class="actions"><button class="primary" type="button" data-action="handoff">找药师核对</button>' +
      '<button class="secondary" type="button" data-action="back">' +
      (filtered ? "返回改查" : "返回输入药名") +
      "</button></div>" +
      "</section>"
    );
  }

  function clarifyHtml(payload) {
    var examples = (payload && payload.examples) || [];
    var exampleButtons = examples.length
      ? '<div class="examples" aria-label="可以照着说的例子"><p class="guide-note">您可以点一句例子，或照着自己的情况说：</p>' +
        examples
          .map(function (example) {
            return (
              '<button class="choice-btn example-btn" type="button" data-symptom-example="' +
              escapeHtml(example) +
              '">' +
              escapeHtml(example) +
              "</button>"
            );
          })
          .join("") +
        "</div>"
      : "";
    return (
      '<section class="empty-state">' +
      '<div class="empty-icon">' +
      icon("info") +
      "</div>" +
      "<h2>还需要核对信息</h2>" +
      "<p>" +
      escapeHtml(
        (payload && payload.message) ||
          "请先输入准确的药名、保健食品名、品牌名或批准文号。"
      ) +
      "</p>" +
      exampleButtons +
      '<div class="actions">' +
      (payload && payload.symptom
        ? '<button class="primary" type="button" data-action="symptom-handoff">找药师核对</button>'
        : '<button class="primary" type="button" data-action="handoff">找药师核对</button>') +
      '<button class="secondary" type="button" data-action="back">返回重查</button>' +
      "</div>" +
      "</section>"
    );
  }

  function errorHtml() {
    return (
      '<section class="empty-state">' +
      '<div class="empty-icon">' +
      icon("alert") +
      "</div>" +
      "<h2>药库没有加载成功</h2>" +
      "<p>" +
      escapeHtml(state.error || "请检查网络后重试。") +
      "</p>" +
      '<div class="actions"><button class="primary" type="button" data-action="retry">重新加载</button></div>' +
      "</section>"
    );
  }

  function largeToggleHtml() {
    return (
      '<button class="nav-large" type="button" data-action="large" aria-pressed="' +
      (state.large ? "true" : "false") +
      '" title="大字模式">大字</button>'
    );
  }

  function detailToolsHtml(record) {
    var id = recordId(record);
    var isSupplement = recordType(record) === "supplement";
    return (
      '<div class="tools">' +
      '<button class="tool" type="button" data-action="large" aria-pressed="' +
      (state.large ? "true" : "false") +
      '">' +
      icon("type") +
      (state.large ? "关闭大字" : "大字") +
      "</button>" +
      '<button class="tool red" type="button" data-action="handoff">' +
      icon("pharmacist") +
      "找药师</button>" +
      '<button class="tool" type="button" data-action="save-cabinet">' +
      icon("book") +
      (isInCabinet(id) ? "已在药箱" : "存药箱") +
      "</button>" +
      (isSupplement
        ? ""
        : '<button class="tool" type="button" data-action="plan">' +
          icon("clock") +
          "用药计划</button>") +
      '<button class="tool" type="button" data-action="card">' +
      icon("clipboard") +
      "用药卡</button>" +
      "</div>" +
      '<button class="detail-print" type="button" data-action="print-detail">' +
      icon("printer") +
      "打印完整说明书</button>"
    );
  }

  function quickDoseFor(record) {
    var fallback = {
      confident: false,
      doseLabel: "一次用多少",
      doseValue: "",
      frequencyLabel: "一天几次",
      frequencyValue: "",
      timing: "",
      timingText: "",
      rawText: usefulLabel(
        (record && (record.how_to_take_label || record.usage)) || ""
      ),
      lowReason: "unavailable"
    };
    if (
      !window.MedQuickDose ||
      typeof window.MedQuickDose.build !== "function"
    ) {
      return fallback;
    }
    var source = record;
    if (recordType(record) === "supplement") {
      source = {
        drug_name: recordName(record),
        how_to_take_label: record.usage || record.how_to_take_label || "",
        quick_dose_label: record.quick_dose_label,
        quick_dose_value: record.quick_dose_value,
        quick_frequency_label: record.quick_frequency_label,
        quick_frequency_value: record.quick_frequency_value,
        quick_timing: record.quick_timing
      };
    }
    try {
      return window.MedQuickDose.build(source) || fallback;
    } catch (error) {
      return fallback;
    }
  }

  function quickTimingFallback(record) {
    var text = usefulLabel(record && record.timing_label);
    if (!text) return "";
    if (/未单列|请按说明书/.test(text)) return "";
    return text;
  }

  function quickRawDisplay(text) {
    text = String(text || "").replace(/\s+/g, " ").trim();
    if (text.length > 180) return text.slice(0, 180) + "……";
    return text;
  }

  function quickRedFlag(record) {
    var text = usefulLabel(record.red_flags);
    if (!text) return "";
    text = text.replace(/\s+/g, " ").trim();
    var stop = text.search(/[。；;]/);
    if (stop > 0 && stop < 52) text = text.slice(0, stop);
    if (text.length > 52) text = text.slice(0, 52) + "…";
    return (
      '<div class="quick-alert"><strong>这些情况要马上就医</strong><p>' +
      escapeHtml(text) +
      "</p></div>"
    );
  }

  function quickCardHtml(record) {
    var quick = quickDoseFor(record);
    var brand = brandLabel(record);
    var meta = [brand, record.manufacturer].filter(Boolean).join(" · ");
    var spec = [record.strength, record.dosage_form].filter(Boolean).join(" · ");
    var rawText =
      quick.rawText || usefulLabel(record.how_to_take_label || record.usage) || "";
    var rawDisplay = quickRawDisplay(rawText);
    var timingText =
      quick.timingText ||
      quick.timing ||
      (quick.confident ? "" : quickTimingFallback(record));
    var timingHtml = timingText
      ? '<div class="quick-timing"><span class="quick-key">怎么吃</span><p>' +
        escapeHtml(timingText) +
        "</p></div>"
      : "";
    var quickBody;
    if (quick.confident) {
      quickBody =
        '<div class="quick-row"><span class="quick-key">' +
        escapeHtml(quick.doseLabel) +
        '</span><strong class="quick-value">' +
        escapeHtml(quick.doseValue) +
        "</strong></div>" +
        '<div class="quick-row"><span class="quick-key">' +
        escapeHtml(quick.frequencyLabel) +
        '</span><strong class="quick-value">' +
        escapeHtml(quick.frequencyValue) +
        "</strong></div>" +
        timingHtml;
    } else {
      quickBody =
        '<div class="quick-raw-block"><span class="quick-key">说明书怎么用</span><p class="quick-raw-text">' +
        escapeHtml(
          rawDisplay || "说明书里没有可用的用法用量信息，请咨询医生或药师。"
        ) +
        "</p></div>" +
        timingHtml;
    }
    return (
      '<section class="drug-card quick-card">' +
      '<div class="quick-head">' +
      '<div class="quick-thumb">' +
      packageThumbHtml(record) +
      "</div>" +
      '<div class="quick-title">' +
      (meta ? '<p class="quick-brand">' + escapeHtml(meta) + "</p>" : "") +
      "<h2>" +
      escapeHtml(recordName(record)) +
      "</h2>" +
      '<p class="quick-spec">' +
      escapeHtml(spec || "规格未注明") +
      "</p>" +
      "</div></div>" +
      '<div class="quick-grid">' +
      quickBody +
      "</div>" +
      quickRedFlag(record) +
      (quick.confident
        ? ""
        : rawDisplay
        ? '<p class="quick-fallback-note">以上是说明书原文的用法用量；展开下方可以看完整说明。</p>'
        : '<p class="quick-fallback-note">说明书没有提供用法用量信息，请咨询医生或药师。</p>') +
      "</section>"
    );
  }

  function quickVoiceHtml(record) {
    var hasAudio = Boolean(String(record.speech_audio || "").trim());
    return (
      '<div class="quick-voice">' +
      '<button id="speak-btn" class="primary speak-cta" type="button" data-action="speak" aria-pressed="false">' +
      icon("speaker") +
      "听语音播报</button>" +
      '<p class="quick-voice-hint">' +
      (hasAudio
        ? "小鲸鱼用大白话念给您听，点一下开始，再点停止。"
        : "点一下，按这条药的说明念给您听；首次播放现配几秒，之后秒开。") +
      "</p>" +
      '<p id="speech-status" class="status-line speech-line" aria-live="polite"></p>' +
      "</div>"
    );
  }

  function detailAskHtml(question) {
    var chips = ["怎么吃", "饭前还是饭后", "漏服怎么办", "有什么副作用"];
    return (
      '<section class="detail-ask">' +
      '<label class="search-label" for="detail-question">还想问这盒药什么？</label>' +
      '<form id="detail-question-form" class="detail-question-form">' +
      '<div class="question-row">' +
      '<input id="detail-question" class="question-input" name="detailQuestion" type="text" autocomplete="off" placeholder="比如：漏服怎么办、能不能停药" value="' +
      escapeHtml(question || "") +
      '" />' +
      "</div>" +
      '<div class="chip-row" aria-label="常见追问">' +
      chips
        .map(function (chip) {
          return (
            '<button class="chip" type="button" data-detail-question="' +
            escapeHtml(chip) +
            '">' +
            escapeHtml(chip) +
            "</button>"
          );
        })
        .join("") +
      "</div>" +
      '<div class="actions"><button class="secondary" type="submit">问一句</button></div>' +
      "</form>" +
      '<p id="detail-question-status" class="status-line" aria-live="polite"></p>' +
      '<p class="camera-note">这里只帮您找说明书对应段落，不能替代医生或药师；问加量、停药、换药会被拦下并引导咨询药师。</p>' +
      "</section>"
    );
  }

  function questionSectionTitles(question, isSupplement) {
    var q = normalize(question);
    var titles = [];
    function add(title) {
      if (titles.indexOf(title) === -1) titles.push(title);
    }
    if (isSupplement) {
      if (/怎么吃|怎么食用|食用方法|吃多少|用量/.test(q)) add("食用方法");
      if (/保健功能|有什么用|治什么|作用/.test(q)) add("保健功能");
      if (/谁能吃|适宜人群|适合/.test(q)) add("适宜人群");
      if (/谁不能|不能吃|不适宜/.test(q)) add("不适宜人群");
      if (/注意|禁忌/.test(q)) add("注意事项");
      return titles;
    }
    if (/怎么吃|用法|用量|吃几片|一次吃|一天吃|剂量|服用方法/.test(q)) add("怎么吃");
    if (/饭前|饭后|空腹|睡前|什么时候吃/.test(q)) add("什么时候吃");
    if (/漏服|漏吃|忘记|忘了吃/.test(q)) add("忘记吃怎么办");
    if (/副作用|不良反应|不舒服|过敏/.test(q)) add("可能的不舒服");
    if (/治什么|适应症|干嘛|什么病|作用/.test(q)) add("用来干嘛");
    if (/禁忌|不能吃|哪些人|注意什么|注意事项/.test(q)) add("哪些人要先问医生");
    if (/保存|储存|贮藏|放多久|放哪里|怎么放/.test(q)) add("怎么保存");
    if (/马上就医|急诊|危险|什么情况/.test(q)) add("什么情况马上就医");
    return titles;
  }

  function detailAnswerHtml(question, sections, isSupplement) {
    var q = String(question || "").trim();
    if (!q) return "";
    var titles = questionSectionTitles(q, isSupplement);
    var matched = sections.filter(function (section) {
      return titles.indexOf(section.title) !== -1;
    });
    var body = matched.length
      ? matched
          .map(function (section) {
            return (
              "<p><strong>" +
              escapeHtml(section.title) +
              "</strong>：" +
              escapeHtml(section.content) +
              "</p>"
            );
          })
          .join("")
      : "<p>说明书里没有直接对应的一段。下面已列出完整内容；仍不清楚请问药师，不要自行判断。</p>";
    return (
      '<div class="safety-note detail-answer"><strong>您问的是：' +
      escapeHtml(q) +
      "</strong>" +
      body +
      '<p class="guide-note">以上只复述公开' +
      (isSupplement ? "标签" : "说明书") +
      "，不能替代医生或药师。</p></div>"
    );
  }

  function detailAnswerFor(payload, sections) {
    return detailAnswerHtml(
      payload && payload.question,
      sections,
      payload && recordType(payload.record) === "supplement"
    );
  }

  function resultHtml(payload) {
    if (recordType(payload.record) === "supplement") {
      return supplementResultHtml(payload);
    }
    var view = buildResult(payload.record);
    var labelOnly =
      payload.safety && payload.safety.status === "answer_with_label";
    var baseOnly = view.source.name === "药品基础信息";
    var sections = view.sections
      .map(function (section, index) {
        return (
          '<li><span class="num">' +
          String(index + 1).padStart(2, "0") +
          '</span><div class="section-body"><h3>' +
          escapeHtml(section.title) +
          "</h3><p>" +
          escapeHtml(section.content) +
          "</p></div></li>"
        );
      })
      .join("");

    return (
      '<div class="result-nav">' +
      '<button class="back-btn" type="button" data-action="back">' +
      icon("arrowLeft") +
      "返回</button>" +
      '<div class="result-nav-right"><span>公开说明书</span>' +
      '<button class="nav-voice" type="button" data-action="speak" aria-pressed="false">' +
      icon("speaker") +
      "听语音</button>" +
      largeToggleHtml() +
      "</div></div>" +
      '<div id="result-root" class="' +
      (state.large ? "large-text" : "") +
      '">' +
      typeStripHtml(payload.record) +
      quickCardHtml(payload.record) +
      quickVoiceHtml(payload.record) +
      detailAskHtml(payload.question) +
      detailAnswerFor(payload, view.sections) +
      '<details class="quick-details">' +
      '<summary class="quick-expand"><span class="quick-expand-closed">展开完整说明</span><span class="quick-expand-open">收起完整说明</span></summary>' +
      '<div class="detail-full">' +
      '<section class="drug-card detail-card">' +
      '<div class="drug-visual">' +
      packagePhotoHtml(payload.record) +
      "</div>" +
      '<div class="drug-body">' +
      '<p class="drug-meta">' +
      (view.drug.brand ? escapeHtml(view.drug.brand) + " · " : "") +
      escapeHtml(view.drug.manufacturer || "厂家未注明") +
      " · " +
      escapeHtml(view.drug.strength || "规格未注明") +
      "</p>" +
      "<h2>" +
      escapeHtml(view.drug.name) +
      "</h2>" +
      '<p class="drug-form">' +
      escapeHtml(view.drug.dosageForm || "剂型未注明") +
      "</p>" +
      (String(payload.record.approval_number || "").trim()
        ? '<p class="drug-approval">' +
          escapeHtml(payload.record.approval_number) +
          "</p>"
        : "") +
      '<span class="verified">' +
      icon("check") +
      (baseOnly ? "药品 · 基础信息" : "已整理") +
      "</span>" +
      (baseOnly ? "" : typeBadgeHtml(payload.record)) +
      "</div>" +
      "</section>" +
      detailToolsHtml(payload.record) +
      (labelOnly
        ? '<div class="safety-note"><strong>只复述说明书</strong>下面内容只来自公开说明书，不能替代医生或药师的个体化判断。</div>'
        : "") +
      '<div class="summary-card"><strong>先看这一句</strong><p>' +
      escapeHtml(view.keyPoint) +
      "</p></div>" +
      xiaoheiNoteHtml(payload.record) +
      '<ol class="sections">' +
      sections +
      "</ol>" +
      '<section class="source-card"><h3>资料来源</h3><dl class="source-grid">' +
      '<div class="source-item"><dt>来源名称</dt><dd>' +
      escapeHtml(view.source.name) +
      "</dd></div>" +
      '<div class="source-item"><dt>来源版本</dt><dd>' +
      escapeHtml(view.source.version) +
      "</dd></div>" +
      '<div class="source-item"><dt>修订日期</dt><dd>' +
      escapeHtml(view.source.revisionDate) +
      "</dd></div>" +
      '<div class="source-item"><dt>整理状态</dt><dd>' +
      (baseOnly ? "待补说明书" : "已整理") +
      (view.source.reviewDate
        ? " · " + escapeHtml(view.source.reviewDate)
        : "") +
      "</dd></div>" +
      '</dl>' +
      (view.source.url
        ? '<p class="source-link"><a href="' +
          escapeHtml(view.source.url) +
          '" target="_blank" rel="noreferrer">查看说明书原文</a></p>'
        : "") +
      '<p class="source-disclaimer">' +
      escapeHtml(view.disclaimer) +
      "</p></section></div></details></div>"
    );
  }

  function supplementResultHtml(payload) {
    var view = buildSupplementResult(payload.record);
    var labelOnly =
      payload.safety && payload.safety.status === "answer_with_label";
    var sections = view.sections
      .map(function (section, index) {
        return (
          '<li><span class="num">' +
          String(index + 1).padStart(2, "0") +
          '</span><div class="section-body"><h3>' +
          escapeHtml(section.title) +
          "</h3><p>" +
          escapeHtml(section.content) +
          "</p></div></li>"
        );
      })
      .join("");

    return (
      '<div class="result-nav">' +
      '<button class="back-btn" type="button" data-action="back">' +
      icon("arrowLeft") +
      "返回</button>" +
      '<div class="result-nav-right"><span>保健食品标签</span>' +
      '<button class="nav-voice" type="button" data-action="speak" aria-pressed="false">' +
      icon("speaker") +
      "听语音</button>" +
      largeToggleHtml() +
      "</div></div>" +
      '<div id="result-root" class="' +
      (state.large ? "large-text" : "") +
      '">' +
      typeStripHtml(payload.record) +
      quickCardHtml(payload.record) +
      quickVoiceHtml(payload.record) +
      detailAskHtml(payload.question) +
      detailAnswerFor(payload, view.sections) +
      '<details class="quick-details">' +
      '<summary class="quick-expand"><span class="quick-expand-closed">展开完整说明</span><span class="quick-expand-open">收起完整说明</span></summary>' +
      '<div class="detail-full">' +
      '<section class="drug-card detail-card is-supplement">' +
      '<div class="drug-visual">' +
      packagePhotoHtml(payload.record) +
      "</div>" +
      '<div class="drug-body">' +
      '<p class="drug-meta">' +
      (view.product.brand ? escapeHtml(view.product.brand) + " · " : "") +
      escapeHtml(view.product.manufacturer || "厂家未注明") +
      " · " +
      escapeHtml(view.product.strength || "规格未注明") +
      "</p>" +
      "<h2>" +
      escapeHtml(view.product.name) +
      "</h2>" +
      '<p class="drug-form">' +
      escapeHtml(view.product.dosageForm || "剂型未注明") +
      "</p>" +
      (String(view.product.approvalNumber || "").trim()
        ? '<p class="drug-approval">' +
          escapeHtml(view.product.approvalNumber) +
          "</p>"
        : "") +
      '<span class="verified">' +
      icon("check") +
      "已整理" +
      "</span>" +
      typeBadgeHtml(payload.record) +
      "</div>" +
      "</section>" +
      detailToolsHtml(payload.record) +
      (labelOnly
        ? '<div class="safety-note"><strong>只复述标签</strong>下面内容只来自公开标签，不能替代医生或药师的个体化判断。</div>'
        : "") +
      '<div class="summary-card"><strong>先看这一句</strong><p>' +
      escapeHtml(view.keyPoint) +
      "</p></div>" +
      xiaoheiNoteHtml(payload.record) +
      '<ol class="sections">' +
      sections +
      "</ol>" +
      '<section class="source-card"><h3>资料来源</h3><dl class="source-grid">' +
      '<div class="source-item"><dt>批准文号</dt><dd>' +
      escapeHtml(view.product.approvalNumber || "标签未注明") +
      "</dd></div>" +
      '<div class="source-item"><dt>文号类型</dt><dd>' +
      escapeHtml(view.product.approvalType || "保健食品") +
      "</dd></div>" +
      '<div class="source-item"><dt>来源版本</dt><dd>' +
      escapeHtml(view.source.version) +
      "</dd></div>" +
      '<div class="source-item"><dt>整理状态</dt><dd>已整理' +
      (view.source.reviewDate
        ? " · " + escapeHtml(view.source.reviewDate)
        : "") +
      "</dd></div>" +
      "</dl>" +
      (view.source.url
        ? '<p class="source-link"><a href="' +
          escapeHtml(view.source.url) +
          '" target="_blank" rel="noreferrer">查看标签来源</a></p>'
        : "") +
      '<p class="source-disclaimer">' +
      escapeHtml(view.disclaimer) +
      "</p></section></div></details></div>"
    );
  }

  function symptomResultHtml(payload) {
    var result = payload.result;
    var guide = result.guide;
    var risk = {
      low: {
        label: "可以先观察",
        className: "low",
        note: "目前没有看到急症信号，先按下面做，继续观察变化。"
      },
      medium: {
        label: "建议咨询药师",
        className: "medium",
        note: "这种情况更适合先问药师或医生，不要只靠自行用药。"
      },
      high: {
        label: "建议尽快就医",
        className: "high",
        note: "症状或人群风险偏高，建议尽快让医生判断，先不要自行用药。"
      },
      emergency: {
        label: "立即就医",
        className: "emergency",
        note: "出现急症信号，请立即拨打 120 或让身边的人马上送医。"
      }
    }[result.level] || {
      label: "建议咨询药师",
      className: "medium",
      note: "先让药师或医生判断。"
    };

    var flags = (result.flags || []).length
      ? '<div class="caution-strip">' +
        icon("alert") +
        "<div><strong>需要特别注意</strong><ul>" +
        result.flags
          .map(function (flag) {
            return "<li>" + escapeHtml(flag) + "</li>";
          })
          .join("") +
        "</ul></div></div>"
      : "";

    var possible = (guide.possible || []).length
      ? '<section class="guide-block"><div class="guide-icon">' +
        icon("search") +
        '</div><div><h3>可能相关的情况</h3><p class="guide-note">不是诊断，只是帮您和药师沟通。</p><ul class="dot-list">' +
        guide.possible
          .map(function (item) {
            return "<li>" + escapeHtml(item) + "</li>";
          })
          .join("") +
        "</ul></div></section>"
      : "";

    var care = (guide.care || []).length
      ? '<section class="guide-block"><div class="guide-icon">' +
        icon("check") +
        '</div><div><h3>现在可以先做</h3><ul class="check-list">' +
        guide.care
          .map(function (item) {
            return (
              "<li>" + icon("check") + "<span>" + escapeHtml(item) + "</span></li>"
            );
          })
          .join("") +
        "</ul></div></section>"
      : "";

    var medItems = guide.meds || [];
    if (result.person === "儿童") {
      medItems = medItems.filter(function (item) {
        return /儿童|孩子|宝宝|婴儿|体重/.test(item);
      });
      if (medItems.length === 0) {
        medItems = [
          "儿童用药先让医生或药师按年龄体重确认，不要自行用成人药"
        ];
      }
    } else if (result.person === "孕妇" || result.person === "哺乳期") {
      medItems = [];
    } else if (result.person === "老人") {
      // 老人分诊不要把儿童剂型提示混进来。
      medItems = medItems.filter(function (item) {
        return !/儿童|孩子|宝宝|婴儿|体重/.test(item);
      });
    }

    var meds =
      medItems.length &&
      result.level !== "high" &&
      result.level !== "emergency"
        ? '<section class="guide-block med-block"><div class="guide-icon">' +
          icon("pill") +
          '</div><div><h3>可以问医生或药师的药</h3><p class="guide-note">只给药物类别，不是处方；用前让药师核对禁忌和正在吃的药。</p><ul class="med-list">' +
          medItems
            .map(function (item) {
              return (
                "<li>" + icon("pill") + "<span>" + escapeHtml(item) + "</span></li>"
              );
            })
            .join("") +
          "</ul></div></section>"
        : "";

    var avoid = (guide.avoid || []).length
      ? '<section class="guide-block avoid-block"><div class="guide-icon">' +
        icon("alert") +
        '</div><div><h3>先别做</h3><ul class="avoid-list">' +
        guide.avoid
          .map(function (item) {
            return "<li>" + escapeHtml(item) + "</li>";
          })
          .join("") +
        "</ul></div></section>"
      : "";

    var urgent = (guide.urgent || []).length
      ? '<section class="urgent-card"><div class="urgent-head">' +
        icon("alert") +
        "<strong>这些情况马上去医院</strong></div><ul>" +
        guide.urgent
          .map(function (item) {
            return "<li>" + escapeHtml(item) + "</li>";
          })
          .join("") +
        "</ul></section>"
      : "";

    var actions =
      '<div class="actions">' +
      (result.level === "emergency"
        ? '<a class="primary danger" href="tel:120">拨打 120</a>'
        : "") +
      '<button class="secondary" type="button" data-action="symptom-handoff">找药师核对</button>' +
      '<button class="link-back" type="button" data-action="symptom-reset">重新描述症状</button>' +
      "</div>";

    return (
      '<div class="result-nav">' +
      '<button class="back-btn" type="button" data-action="back">' +
      icon("arrowLeft") +
      "返回</button>" +
      "<span>症状分诊</span>" +
      "</div>" +
      '<section class="symptom-hero level-' +
      risk.className +
      '">' +
      '<div class="risk-row"><span class="risk-badge ' +
      risk.className +
      '">' +
      escapeHtml(risk.label) +
      '</span><span class="not-diagnosis">不是诊断</span></div>' +
      "<h2>" +
      escapeHtml(guide.title) +
      "</h2>" +
      "<p>" +
      escapeHtml(guide.summary) +
      "</p>" +
      '<p class="risk-note">' +
      escapeHtml(risk.note) +
      "</p>" +
      '<div class="context-row"><span>' +
      icon("user") +
      escapeHtml(result.person) +
      "</span><span>" +
      icon("clock") +
      escapeHtml(result.duration) +
      "</span></div>" +
      "</section>" +
      flags +
      possible +
      care +
      meds +
      avoid +
      urgent +
      '<p class="triage-disclaimer">症状分诊只帮您判断轻重和就医时机，不能替代医生面诊，也不开处方。用药前请让药师核对禁忌和正在吃的其他药。</p>' +
      actions
    );
  }

  function cabinetHtml() {
    if (!state.cabinet.length) {
      return (
        '<section class="empty-state"><div class="empty-icon">' +
        icon("book") +
        "</div><h2>药箱还是空的</h2><p>在药品详情里点“放进药箱”，下次就能从这里直接打开。药箱只存在这台设备，不会上传。</p>" +
        '<div class="actions"><button class="primary" type="button" data-action="back">回首页找药</button></div></section>'
      );
    }
    var summary = expirySummary();
    var summaryText =
      "共 " +
      state.cabinet.length +
      " 种。" +
      (summary.expired ? "已过期 " + summary.expired + " 种。" : "") +
      (summary.soon ? "30 天内到期 " + summary.soon + " 种。" : "") +
      "只存在这台设备，换设备或清理浏览器数据后会消失。";
    var warning =
      summary.expired || summary.soon
        ? '<p class="cabinet-warning' +
          (summary.expired ? " is-danger" : "") +
          '">先核对药盒上的有效期；过期药不要吃，按当地药品回收点处理。</p>'
        : "";
    var items = state.cabinet
      .slice()
      .reverse()
      .map(function (item) {
        var record = item.record || {};
        var id = recordId(record);
        var saved = String(item.saved_at || "").slice(0, 10);
        var info = expiryInfo(item);
        return (
          '<li><div class="cabinet-row">' +
          '<button class="cabinet-main" type="button" data-action="cabinet-open" data-id="' +
          escapeHtml(id) +
          '">' +
          '<span class="cabinet-top">' +
          typeBadgeHtml(record) +
          '<span class="cabinet-date">收藏 ' +
          escapeHtml(saved) +
          '</span><span class="cabinet-expiry-badge' +
          (info.tone === "expired"
            ? " is-expired"
            : info.tone === "soon"
              ? " is-soon"
              : info.tone === "ok"
                ? " is-ok"
                : "") +
          '">' +
          escapeHtml(info.text) +
          "</span></span>" +
          "<strong>" +
          escapeHtml(recordName(record) || "未命名") +
          "</strong><span>" +
          escapeHtml(record.manufacturer || "厂家未注明") +
          " · " +
          escapeHtml(record.strength || "规格未注明") +
          "</span></button>" +
          '<button class="cabinet-remove" type="button" data-action="cabinet-remove" data-id="' +
          escapeHtml(id) +
          '" aria-label="从药箱移除">移除</button>' +
          '<label class="cabinet-expiry-field"><span>有效期</span><input type="date" data-expiry-id="' +
          escapeHtml(id) +
          '" value="' +
          escapeHtml(item.expiry || "") +
          '" aria-label="填写药盒有效期" /></label>' +
          "</div></li>"
        );
      })
      .join("");
    return (
      '<div class="result-nav"><button class="back-btn" type="button" data-action="back">' +
      icon("arrowLeft") +
      "返回</button><span>我的药箱</span></div>" +
      '<section class="sheet cabinet-sheet"><h2>我的药箱</h2>' +
      '<p class="lead">' +
      summaryText +
      "</p>" +
      warning +
      '<ul class="cabinet-list">' +
      items +
      "</ul>" +
      '<p class="form-note">有效期请照药盒或瓶身填写，填错会误判；药箱只做收藏，不代替医生或药师的用药判断。</p>' +
      "</section>"
    );
  }

  function categoryPhotoCounts() {
    var counts = {};
    approvedRecords().forEach(function (record) {
      if (!savedBoxPhoto(record) && !realImageFor(record)) return;
      (record.categories || []).forEach(function (id) {
        if (id) counts[id] = (counts[id] || 0) + 1;
      });
    });
    return counts;
  }

  function categoryRecordsFor(categoryId) {
    var records = approvedRecords().filter(function (record) {
      return (record.categories || []).indexOf(categoryId) !== -1;
    });
    var withPhoto = [];
    var withoutPhoto = [];
    records.forEach(function (record) {
      if (savedBoxPhoto(record) || realImageFor(record)) {
        withPhoto.push(record);
      } else {
        withoutPhoto.push(record);
      }
    });
    withPhoto.sort(function (a, b) {
      return (a.manufacturer ? 0 : 1) - (b.manufacturer ? 0 : 1);
    });
    return withPhoto.concat(withoutPhoto);
  }

  function categoryHtml(payload) {
    var category = payload.category || {};
    var matches = payload.matches || [];
    var total = typeof payload.total === "number" ? payload.total : matches.length;
    var hasMore = total > matches.length;
    var remaining = Math.max(total - matches.length, 0);
    var percent = total ? Math.min(100, Math.round((matches.length / total) * 100)) : 0;
    var photoTotal =
      typeof payload.photoTotal === "number"
        ? payload.photoTotal
        : matches.filter(function (record) {
            return savedBoxPhoto(record) || realImageFor(record);
          }).length;
    var photoNote =
      photoTotal >= CATEGORY_PAGE_SIZE
        ? "本类已有实拍药盒图 " + photoTotal + " 张，首屏优先展示有图的条目；"
        : "本类现有实拍药盒图 " +
          photoTotal +
          " 张，已全部排在首屏，其余条目后续继续补图；";
    var items = matches.map(recordSummaryCardHtml).join("");
    return (
      '<div class="result-nav"><button class="back-btn" type="button" data-action="back">' +
      icon("arrowLeft") +
      "返回</button><span>按用途找药</span></div>" +
      '<section class="sheet category-sheet">' +
      '<div class="category-head"><h2>' +
      escapeHtml(category.name || "分类药库") +
      '</h2><div class="category-badges"><span class="category-count">共 ' +
      total +
      ' 条</span><span class="category-photo-badge">实拍图 ' +
      photoTotal +
      " 张</span></div></div>" +
      '<p class="lead">按说明书用途粗分，共 ' +
      total +
      " 条。" +
      photoNote +
      "每张卡片先列成分、用途、用法和禁忌摘要；" +
      (hasMore ? "点「加载更多」继续往下看。" : "") +
      "这不是诊断，同一种药可能同时出现在其他分类里。</p>" +
      '<div class="catalog-progress" aria-live="polite"><div class="catalog-progress-text"><span>已显示 <strong>' +
      matches.length +
      "</strong> / " +
      total +
      " 条</span><span>" +
      (hasMore ? "还有 " + remaining + " 条" : "已全部显示") +
      "</span></div>" +
      '<div class="catalog-progress-bar"><i style="width:' +
      percent +
      '%"></i></div></div>' +
      '<ul class="choice-list category-list">' +
      items +
      "</ul>" +
      (hasMore
        ? '<div class="load-more-wrap"><button class="load-more-btn" type="button" data-action="category-more">↓ 加载更多<span class="load-more-count">还有 ' +
          remaining +
          " 条</span></button><p class=\"load-more-hint\">点一次多列 " +
          CATEGORY_PAGE_SIZE +
          " 条，像翻目录一样继续往下看</p></div>"
        : '<p class="list-end-note">已经到底了，共 ' +
          total +
          " 条。</p>") +
      (state.listDetailFailed
        ? '<button class="link-back list-retry-detail" type="button" data-action="list-retry-detail">有些说明书摘要没加载出来，点这里重试</button>'
        : "") +
      '<p class="form-note">如果症状持续、加重，或您是孕妇、儿童、老人、正在吃其他药，先问医生或药师。</p>' +
      '<button class="link-back" type="button" data-action="back">返回</button></section>'
    );
  }

  function planHistoryHtml(plan) {
    var times = plan.times || [];
    if (!times.length) return "";
    var todayDate = parseDateKey(dateKey());
    var start = parseDateKey(plan.start) || todayDate;
    var from = addDays(todayDate, -6);
    if (start > from) from = start;
    var end = planEndDate(plan) || todayDate;
    if (end > todayDate) end = todayDate;
    if (end < from) return "";

    var yesterdayKey = dateKey(addDays(new Date(), -1));
    var rows = [];
    for (var day = new Date(from.getTime()); day <= end; day = addDays(day, 1)) {
      var key = dateKey(day);
      var taken = ((plan.taken && plan.taken[key]) || []).filter(function (time) {
        return times.indexOf(time) !== -1;
      });
      var count = taken.length;
      var total = times.length;
      var tone = count >= total ? "is-full" : count > 0 ? "is-partial" : "is-empty";
      var label =
        key === dateKey()
          ? "今天"
          : key === yesterdayKey
            ? "昨天"
            : key.slice(5).replace("-", "/");
      rows.push(
        '<li class="plan-history-row ' +
        tone +
        '"><span class="plan-history-day">' +
        escapeHtml(label) +
        '</span><span class="plan-history-count">' +
        count +
        "/" +
        total +
        '</span><span class="plan-history-bar"><i style="width:' +
        Math.round((count / total) * 100) +
        '%"></i></span></li>'
      );
    }
    if (!rows.length) return "";
    return (
      '<section class="plan-history"><div class="plan-history-head"><strong>最近 7 天打卡</strong><span>只记录这台设备上的点击</span></div><ul>' +
      rows.join("") +
      "</ul></section>"
    );
  }

  function padIcs(value) {
    return String(value).padStart(2, "0");
  }

  function icsDateValue(date, time) {
    var parts = String(time || "08:00").split(":");
    return (
      date.getFullYear() +
      padIcs(date.getMonth() + 1) +
      padIcs(date.getDate()) +
      "T" +
      padIcs(parts[0] || 8) +
      padIcs(parts[1] || 0) +
      "00"
    );
  }

  function icsEndValue(date, time) {
    var parts = String(time || "08:00").split(":");
    var end = new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      Number(parts[0] || 8),
      Number(parts[1] || 0) + 15,
      0
    );
    return (
      end.getFullYear() +
      padIcs(end.getMonth() + 1) +
      padIcs(end.getDate()) +
      "T" +
      padIcs(end.getHours()) +
      padIcs(end.getMinutes()) +
      "00"
    );
  }

  function icsStamp() {
    return new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}Z$/, "Z");
  }

  function icsEscape(value) {
    return String(value == null ? "" : value)
      .replace(/\\/g, "\\\\")
      .replace(/\r?\n/g, "\\n")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,");
  }

  function icsFold(line) {
    var encoder = new TextEncoder();
    var text = String(line || "");
    var output = "";
    var chunk = "";
    var bytes = 0;
    for (var i = 0; i < text.length; i += 1) {
      var character = text.charAt(i);
      var size = encoder.encode(character).length;
      if (bytes + size > 73 && chunk) {
        output += (output ? "\r\n " : "") + chunk;
        chunk = character;
        bytes = size;
      } else {
        chunk += character;
        bytes += size;
      }
    }
    return output + (output ? "\r\n " : "") + chunk;
  }

  function planExportWindow(plan) {
    var today = parseDateKey(dateKey());
    var start = parseDateKey(plan.start) || today;
    var end = planEndDate(plan);
    var from = start > today ? start : today;
    if (end && end < from) return null;
    var count = end ? diffDays(from, end) + 1 : 30;
    count = Math.max(1, Math.min(60, count));
    return { start: from, count: count };
  }

  function buildIcs(plans) {
    var lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//MedGuide//Patient Label//CN",
      "CALSCALE:GREGORIAN",
      "METHOD:PUBLISH",
      "X-WR-CALNAME:用药说明"
    ];
    var stamp = icsStamp();
    var eventCount = 0;
    (plans || []).forEach(function (plan) {
      if (!plan || !plan.times || !plan.times.length) return;
      var windowInfo = planExportWindow(plan);
      if (!windowInfo) return;
      plan.times.forEach(function (time) {
        if (!/^\d{2}:\d{2}$/.test(String(time || ""))) return;
        eventCount += 1;
        var uid = String(plan.id || plan.name || "plan").replace(/[^a-z0-9-]/gi, "");
        lines.push(
          "BEGIN:VEVENT",
          "UID:medguide-" + uid + "-" + String(time).replace(":", "") + "-" + dateKey(windowInfo.start) + "@hangxi-12.github.io",
          "DTSTAMP:" + stamp,
          "DTSTART:" + icsDateValue(windowInfo.start, time),
          "DTEND:" + icsEndValue(windowInfo.start, time),
          "SUMMARY:" + icsEscape("用药提醒：" + (plan.name || "未命名")),
          "DESCRIPTION:" + icsEscape("按说明书或医嘱。此提醒只帮助记时间，不决定剂量；网页本身不发通知。"),
          "RRULE:FREQ=DAILY;COUNT=" + windowInfo.count,
          "BEGIN:VALARM",
          "TRIGGER:-PT0M",
          "ACTION:DISPLAY",
          "DESCRIPTION:" + icsEscape("该吃药了：" + (plan.name || "未命名")),
          "END:VALARM",
          "END:VEVENT"
        );
      });
    });
    if (!eventCount) return "";
    lines.push("END:VCALENDAR");
    return lines.map(icsFold).join("\r\n") + "\r\n";
  }

  function downloadIcs(plans, fileName) {
    var content = buildIcs(plans);
    if (!content) {
      window.alert("这个计划已经结束，或还没有可导出的服药时间。");
      return;
    }
    var blob = new Blob([content], { type: "text/calendar;charset=utf-8" });
    var url = window.URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = fileName || "medguide-plan-" + dateKey() + ".ics";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () {
      window.URL.revokeObjectURL(url);
    }, 1500);
  }

  function planHtml(payload) {
    var record = payload.record || {};
    var id = recordId(record);
    var existing = planFor(id);
    var defaultTimes = existing ? existing.times : defaultPlanTimes(record);
    var count = Math.min(4, Math.max(1, Number(state.planCount) || defaultTimes.length || 3));
    var draft =
      state.planTimesDraft && state.planTimesDraft.length
        ? state.planTimesDraft
        : defaultTimes;
    var times = draft.slice(0, 4);
    var slots = "";
    for (var i = 0; i < count; i += 1) {
      slots +=
        '<label class="plan-time-label"><span>' +
        (i + 1) +
        '</span><input class="plan-time" type="time" data-plan-slot="' +
        i +
        '" value="' +
        escapeHtml(times[i] || "") +
        '" /></label>';
    }
    var countOptions = [1, 2, 3, 4]
      .map(function (n) {
        return (
          '<option value="' +
          n +
          '"' +
          (n === count ? " selected" : "") +
          ">一天 " +
          n +
          " 次</option>"
        );
      })
      .join("");
    var dayOptions = [
      [3, "先设 3 天"],
      [7, "7 天"],
      [30, "30 天"],
      [0, "长期（手动停）"]
    ]
      .map(function (item) {
        return (
          '<option value="' +
          item[0] +
          '"' +
          ((existing ? Number(existing.days) : 3) === item[0] ? " selected" : "") +
          ">" +
          item[1] +
          "</option>"
        );
      })
      .join("");
    return (
      '<div class="result-nav"><button class="back-btn" type="button" data-action="back">' +
      icon("arrowLeft") +
      "返回</button><span>用药计划</span></div>" +
      '<section class="sheet plan-sheet"><h2>给这盒药设个时间</h2>' +
      '<p class="lead">' +
      escapeHtml(recordName(record)) +
      " · " +
      escapeHtml(record.strength || "规格未注明") +
      "</p>" +
      '<div class="safety-note"><strong>先按说明书或医嘱</strong>这里只帮您记时间，不替您决定吃几次、吃多少。次数和间隔以说明书或医生、药师的话为准。</div>' +
      '<div class="plan-form"><label class="field-label" for="plan-count">一天几次</label><select id="plan-count" class="plan-select">' +
      countOptions +
      '</select><p class="field-label">大概几点吃</p><div class="plan-times">' +
      slots +
      '</div><label class="field-label" for="plan-days">先记多久</label><select id="plan-days" class="plan-select">' +
      dayOptions +
      "</select>" +
      '<label class="plan-remind"><input type="checkbox" id="plan-remind"' +
      (existing && existing.remind === false ? "" : " checked") +
      ' /> 到点响铃提醒我（小鲸鱼喊你吃药，网页开着时才响）</label>' +
      '<div class="actions"><button class="primary" type="button" data-action="save-plan">保存到今日用药</button>' +
      (existing
        ? '<button class="secondary" type="button" data-action="export-calendar" data-id="' +
          escapeHtml(id) +
          '">导出到手机日历</button>' +
          '<button class="secondary" type="button" data-action="remove-plan" data-id="' +
          escapeHtml(id) +
          '">移出计划</button>'
        : "") +
      "</div></div>" +
      '<p class="form-note">计划只存在这台设备；页面打开时能看到今日清单。导出 .ics 后由手机日历提醒，网页本身不会发通知。</p>' +
      (existing ? planHistoryHtml(existing) : "") +
      "</section>"
    );
  }

  function cardClip(text, limit) {
    var value = String(text || "").replace(/\s+/g, " ").trim();
    if (value.length <= limit) return value;
    var cut = value.slice(0, limit);
    var pos = Math.max(
      cut.lastIndexOf("。"),
      cut.lastIndexOf("；"),
      cut.lastIndexOf(";"),
      cut.lastIndexOf("，")
    );
    if (pos > limit * 0.55) cut = cut.slice(0, pos + 1);
    return cut.replace(/[，；;。\s]+$/, "") + "……";
  }

  function cardHtml(payload) {
    var record = payload.record || {};
    var isSupplement = recordType(record) === "supplement";
    var view = isSupplement ? buildSupplementResult(record) : buildResult(record);
    var sections = view.sections || [];
    var pick = function (titles) {
      return sections
        .filter(function (item) {
          return titles.indexOf(item.title) !== -1;
        })
        .map(function (item) {
          return item.content;
        })
        .join(" ");
    };
    var take = isSupplement
      ? pick(["怎么吃"])
      : pick(["怎么吃", "什么时候吃"]);
    var warnings = isSupplement
      ? pick(["不适宜人群", "注意事项"])
      : pick(["哪些人要先问医生", "可能的不舒服", "什么情况马上就医"]);
    take = cardClip(take, 220);
    warnings = cardClip(warnings, 260);
    var text =
      recordName(record) +
      " 用药卡\n" +
      "规格：" +
      (record.strength || "未注明") +
      "\n" +
      "怎么吃：" +
      (take || "看说明书或问药师") +
      "\n" +
      "要注意：" +
      (warnings || "看说明书或问药师") +
      "\n" +
      "来源：" +
      (view.source && view.source.name ? view.source.name : "公开说明书") +
      "\n本卡只复述公开说明书，不能代替医生或药师。";
    return (
      '<div class="result-nav"><button class="back-btn" type="button" data-action="back">' +
      icon("arrowLeft") +
      "返回</button><span>用药卡</span></div>" +
      '<section class="med-card" id="med-card"><p class="card-kicker">用药卡 · 给家人看</p><h2>' +
      escapeHtml(recordName(record)) +
      "</h2><p class=\"card-meta\">" +
      escapeHtml(record.manufacturer || "厂家未注明") +
      " · " +
      escapeHtml(record.strength || "规格未注明") +
      "</p><div class=\"card-line\"><strong>怎么吃</strong><p>" +
      escapeHtml(take || "看说明书或问药师") +
      "</p></div><div class=\"card-line\"><strong>要注意</strong><p>" +
      escapeHtml(warnings || "看说明书或问药师") +
      "</p></div><p class=\"card-foot\">只复述公开说明书，不能代替医生或药师；急症请立即就医或拨打 120。</p></section>" +
      '<div class="card-actions"><button class="primary" type="button" data-action="print-card">打印 / 存 PDF</button><button class="secondary" type="button" data-action="copy-card">复制文字</button></div>' +
      '<textarea id="card-copy-text" class="copy-source" aria-hidden="true">' +
      escapeHtml(text) +
      "</textarea>"
    );
  }

  function viewHtml() {
    if (state.loading && state.view !== "home") {
      return (
        '<section class="empty-state"><div class="empty-icon">' +
        icon("book") +
        "</div><h2>正在加载药库</h2><p>请稍等，正在读取已整理记录；首次打开需要下载药库，之后会直接读本机缓存。</p></section>"
      );
    }
    if (state.detailLoading) {
      return detailLoadingHtml();
    }
    if (state.error && !state.data) {
      return errorHtml();
    }
    switch (state.view) {
      case "selection":
        return selectionHtml(state.payload || {});
      case "multi":
        return multiResultsHtml(state.payload || {});
      case "category":
        return categoryHtml(state.payload || {});
      case "cabinet":
        return cabinetHtml();
      case "plan":
        return planHtml(state.payload || {});
      case "card":
        return cardHtml(state.payload || {});
      case "detail_error":
        return detailErrorHtml(state.payload || {});
      case "safety":
        return safetyHtml(state.payload || {});
      case "handoff":
        return handoffHtml(state.payload || {});
      case "result":
        return resultHtml(state.payload || {});
      case "symptom_result":
        return symptomResultHtml(state.payload || {});
      case "not_found":
        return notFoundHtml(state.payload || {});
      case "clarify":
        return clarifyHtml(state.payload || {});
      default:
        return homeHtml();
    }
  }

  function render() {
    stopSpeaking(false);
    var app = document.getElementById("app");
    if (!app) return;
    app.className = "app view-" + state.view;
    app.innerHTML = headerHtml() + statusHtml() + viewHtml() + footerHtml();
    bindEvents();
    maybeAutoSpeak();
  }

  function maybeAutoSpeak() {
    if (state.view !== "result" || !state.payload || !state.payload.record) return;
    var record = state.payload.record;
    var id = recordId(record);
    if (state.autoSpokenId === id) return;
    state.autoSpokenId = id;
    window.setTimeout(function () {
      if (state.view !== "result" || state.speaking) return;
      if (!document.getElementById("speak-btn")) return;
      speakResult(true);
    }, 320);
  }

  function setView(view, payload) {
    state.view = view;
    state.payload = payload || null;
    if (view === "category" || view === "selection" || view === "multi") {
      state.listDetailFailed = false;
    }
    if (view !== "result") state.autoSpokenId = "";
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

  function handleDetailQuestion(event) {
    event.preventDefault();
    var record = state.payload && state.payload.record;
    var input = document.getElementById("detail-question");
    var status = document.getElementById("detail-question-status");
    var q = input ? input.value.trim() : "";
    if (!record) return;
    if (!q) {
      if (status) status.textContent = "请先写一句想问的问题，或点上面的常见追问。";
      if (input) input.focus();
      return;
    }
    var safety = evaluateSafety(q, recordName(record));
    if (isBlockingSafety(safety.status)) {
      setView("safety", { safety: safety, record: record });
      return;
    }
    showRecordResult(record, q, safety);
  }

  function handleSearch(event) {
    event.preventDefault();
    if (!state.data) {
      if (!state.loading) {
        state.error = "药库还没加载好，请检查网络后刷新重试。";
        render();
      }
      return;
    }
    if (state.mode === "symptom") {
      handleSymptom();
      return;
    }

    var nameInput = document.getElementById("drug-name");
    var questionInput = document.getElementById("question");
    var query = nameInput ? nameInput.value.trim() : "";
    var question = questionInput ? questionInput.value.trim() : "";
    state.query = query;
    state.question = question;

    var queries = parseDrugQueries(query);
    var earlySafety = evaluateSafety(question, query);
    var querySafety = evaluateQuerySafety(query);
    if (safetyPriority(querySafety.status) > safetyPriority(earlySafety.status)) {
      earlySafety = querySafety;
    }
    var interactionQuestion = /(一起吃|同吃|同服|一起服|一起服用|一起使用|同时吃|同时服用|同时使用|一起用|同用|合用|联用|混着吃|一块吃|一块儿吃|相互作用|相冲|冲突)/.test(
      normalize(question + " " + query)
    );
    if (
      interactionQuestion &&
      queries.length > 1 &&
      earlySafety.status === "refuse_handoff"
    ) {
      var interactionFree = (question + " " + query).replace(
        /两种药|多药|一起吃|同吃|同服|一起服用|一起服|一起使用|一起用|同时吃|同时服用|同时使用|同用|合用|联用|混着吃|一块吃|一块儿吃|重复用药|相互作用|相冲|冲突/g,
        " "
      );
      var remainingSafety = evaluateSafety(interactionFree, query);
      earlySafety =
        remainingSafety.status === "answer_with_label"
          ? { status: "pass" }
          : remainingSafety;
    }
    if (earlySafety.status === "ask_clarify") {
      setView("clarify", {
        message:
          "药名还不确定，先别按猜到的药来查。请拍清楚药盒正面（可返回首页用拍照识别），或输入准确的药品通用名、厂家和规格后再试；拿不准可以咨询药师。"
      });
      return;
    }
    if (isBlockingSafety(earlySafety.status)) {
      setView("safety", { safety: earlySafety, record: null });
      return;
    }

    if (!query) {
      setView("clarify", {
        message: "请先输入药名、保健食品名、品牌名或批准文号。"
      });
      return;
    }

    if (queries.length > 5) {
      setView("clarify", {
        message: "一次最多查 5 种药。请减少种类，或分开查。"
      });
      return;
    }
    if (queries.length > 1) {
      var groups = queries.map(function (name) {
        var result = findMatches(name);
        return {
          query: name,
          total: result.total,
          matches: result.records
        };
      });
      var multiMatches = [];
      groups.forEach(function (group) {
        if (group.matches[0]) multiMatches.push(group.matches[0]);
      });
      if (!multiMatches.length) {
        setView("not_found", notFoundPayload(query, queries));
        return;
      }
      var multiPayload = {
        groups: groups,
        matches: multiMatches,
        question: question
      };
      setView("multi", multiPayload);
      hydrateListDetails(multiMatches, function () {
        return state.view === "multi" && state.payload === multiPayload;
      });
      return;
    }

    var found = findMatches(query);
    var matches = found.records;
    if (matches.length === 0) {
      setView("not_found", notFoundPayload(query, queries));
      return;
    }
    if (matches.length > 1) {
      var selectionPayload = {
        matches: matches,
        total: found.total,
        question: question
      };
      setView("selection", selectionPayload);
      hydrateListDetails(matches, function () {
        return state.view === "selection" && state.payload === selectionPayload;
      });
      return;
    }

    openRecord(matches[0], question, earlySafety);
  }

  function handleSymptom() {
    var input = document.getElementById("symptom-text");
    var text = input ? input.value.trim() : state.symptom;
    state.symptom = text;

    if (!text) {
      setView("clarify", {
        message: "请先说说哪里不舒服，比如发热、咳嗽、头痛，持续多久了。"
      });
      return;
    }
    if (text.length < 2) {
      setView("clarify", {
        message: "再具体一点：哪里不舒服、多久了、有没有发热或呼吸困难。"
      });
      return;
    }

    var result = triageSymptom(text, state.person, state.duration);
    if (!result) {
      setView("clarify", {
        symptom: true,
        message:
          "这个描述我还不能可靠分诊，不能拿您的安全去猜。请照着下面任意一句补充“哪里不舒服、多久了”；拿不准也可以直接找药师。",
        examples: [
          "喉咙痛、低烧、咳嗽两天",
          "拉肚子一天，没有血便",
          "头痛，太阳穴胀，昨晚没睡好"
        ]
      });
      return;
    }
    rememberRecentSymptom(text, result.person, result.duration, result.guide.title);
    setView("symptom_result", { result: result });
  }

  function syncInputs() {
    var drugInput = document.getElementById("drug-name");
    if (drugInput) state.query = drugInput.value;
    var questionInput = document.getElementById("question");
    if (questionInput) state.question = questionInput.value;
    var symptomInput = document.getElementById("symptom-text");
    if (symptomInput) state.symptom = symptomInput.value;
  }

  function focusSearch() {
    var id = state.mode === "symptom" ? "symptom-text" : "drug-name";
    var input = document.getElementById(id);
    if (!input) return;
    try {
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "center", behavior: "smooth" });
    } catch (error) {
      input.focus();
    }
  }

  function setSpeakButton(isSpeaking) {
    var button = document.getElementById("speak-btn");
    if (button) {
      button.setAttribute("aria-pressed", isSpeaking ? "true" : "false");
      button.innerHTML =
        icon(isSpeaking ? "stop" : "speaker") +
        (isSpeaking ? "停止语音" : "听语音播报");
    }
    var navButtons = document.querySelectorAll(".nav-voice[data-action='speak']");
    navButtons.forEach(function (navButton) {
      navButton.setAttribute("aria-pressed", isSpeaking ? "true" : "false");
      navButton.innerHTML =
        icon(isSpeaking ? "stop" : "speaker") +
        (isSpeaking ? "停止" : "听语音");
    });
  }

  function stopSpeaking(announce) {
    state.speechToken += 1;
    state.speaking = false;
    if (state.speechAudio) {
      try {
        state.speechAudio.pause();
        state.speechAudio.currentTime = 0;
      } catch (error) {
        // 忽略已释放的音频对象。
      }
      state.speechAudio = null;
    }
    if (state.speechPreload) {
      try {
        state.speechPreload.pause();
      } catch (error) {
        // 忽略预加载对象的释放异常。
      }
      state.speechPreload = null;
    }
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (error) {
        // 某些 WebView 没有 cancel，忽略即可。
      }
    }
    setSpeakButton(false);
    if (announce) {
      var status = document.getElementById("speech-status");
      if (status) status.textContent = "已停止朗读。";
    }
  }

  function pickChineseVoice() {
    if (!("speechSynthesis" in window)) return null;
    var voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return null;
    var preferred = ["Xiaoyi", "晓伊", "Xiaoxiao", "晓晓", "Huihui", "慧慧"];
    var chinese = voices.filter(function (voice) {
      return /^zh[-_]CN/i.test(voice.lang || "");
    });
    for (var i = 0; i < preferred.length; i += 1) {
      for (var j = 0; j < chinese.length; j += 1) {
        if ((chinese[j].name || "").indexOf(preferred[i]) !== -1) {
          return chinese[j];
        }
      }
    }
    var natural = chinese.filter(function (voice) {
      return /natural|online/i.test(voice.name || "");
    });
    return natural[0] || chinese[0] || null;
  }

  function speakWithBrowser(text, token) {
    if (
      !("speechSynthesis" in window) ||
      typeof window.SpeechSynthesisUtterance === "undefined"
    ) {
      state.speaking = false;
      setSpeakButton(false);
      var unsupported = document.getElementById("speech-status");
      if (unsupported) unsupported.textContent = "当前浏览器不支持朗读，请阅读页面文字。";
      return;
    }
    var status = document.getElementById("speech-status");
    var utterance = new SpeechSynthesisUtterance(text);
    var voice = pickChineseVoice();
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang || "zh-CN";
    } else {
      utterance.lang = "zh-CN";
    }
    utterance.rate = 0.9;
    utterance.pitch = 1;
    utterance.onerror = function (event) {
      if (token !== state.speechToken) return;
      if (event && (event.error === "canceled" || event.error === "interrupted")) {
        return;
      }
      state.speaking = false;
      setSpeakButton(false);
      if (status) status.textContent = "朗读暂时失败，不影响文字阅读。";
    };
    utterance.onend = function () {
      if (token !== state.speechToken) return;
      state.speaking = false;
      setSpeakButton(false);
      if (status) status.textContent = "朗读结束。";
    };
    state.speaking = true;
    setSpeakButton(true);
    if (status) status.textContent = "正在朗读，点“停止朗读”可以随时停。";
    try {
      window.speechSynthesis.speak(utterance);
    } catch (error) {
      state.speaking = false;
      setSpeakButton(false);
      if (status) status.textContent = "朗读暂时失败，不影响文字阅读。";
    }
  }

  function buildAudioSources(audioPath) {
    var path = String(audioPath || "").trim();
    if (!path) return [];
    var version = encodeURIComponent(VERSION || "");
    function withVersion(base) {
      if (!version) return base;
      return base + (base.indexOf("?") >= 0 ? "&" : "?") + "v=" + version;
    }
    if (/^https?:\/\//i.test(path)) return [withVersion(path)];
    if (IS_LOCAL) return [withVersion(path)];
    // 国内直接拉 GitHub Pages 的音频可能很慢；优先走实测可用的 cdn.jsdelivr.net，卡住或失败自动回退站内。
    return [withVersion(CDN_FALLBACK + path), withVersion("./" + path)];
  }

  function splitSpeechChunks(text, limit) {
    var clean = String(text || "").replace(/\s+/g, " ").trim();
    var chunks = [];
    if (!clean) return chunks;
    var max = limit || TTS_CHUNK_LIMIT;
    while (clean.length > max) {
      var windowText = clean.slice(0, max);
      var cut = -1;
      var strong = "。！？；!?;\n";
      var i;
      for (i = windowText.length - 1; i >= Math.floor(max * 0.35); i -= 1) {
        if (strong.indexOf(windowText.charAt(i)) !== -1) {
          cut = i + 1;
          break;
        }
      }
      if (cut === -1) {
        var soft = "，,、：:";
        for (i = windowText.length - 1; i >= Math.floor(max * 0.5); i -= 1) {
          if (soft.indexOf(windowText.charAt(i)) !== -1) {
            cut = i + 1;
            break;
          }
        }
      }
      if (cut === -1) cut = max;
      // 避免把 emoji 等代理对从中间切开。
      var lastCode = clean.charCodeAt(cut - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff && cut < clean.length) {
        cut += 1;
      }
      var piece = clean.slice(0, cut).trim();
      if (piece) chunks.push(piece);
      clean = clean.slice(cut).trim();
    }
    if (clean) chunks.push(clean);
    return chunks;
  }

  function buildTtsChunkUrl(chunk) {
    var base = String(TTS_API_BASE || "").replace(/\/+$/, "");
    if (!base) return "";
    return (
      base +
      "/tts?text=" +
      encodeURIComponent(chunk) +
      "&v=" +
      encodeURIComponent(VERSION || "")
    );
  }

  function buildVoiceClipUrl(path) {
    var version = encodeURIComponent(VERSION || "");
    return "./" + path + (version ? "?v=" + version : "");
  }

  // 混合播报顺序：原版开场一句 → 晓伊正文若干段（按实际说明内容）→ 原版结尾。
  // 原版开场/结尾来自首页预生成的原声切片，不消耗任何积分。
  function buildHybridSpeechParts(view) {
    var text = String((view && view.speechText) || "").trim();
    if (!text) return [];
    var isSupplement = Boolean(view && view.product && !view.drug);
    var body = text.replace(/^嗨，我是小鲸鱼。/, "");
    var closingIndex = body.indexOf("最后唠叨一句");
    if (closingIndex >= 0) body = body.slice(0, closingIndex);
    body = body.replace(/[。；;，,\s]+$/g, "").trim();
    var parts = [
      { voice: true, url: buildVoiceClipUrl("audio/voice/open.mp3") }
    ];
    var chunks = splitSpeechChunks(body, TTS_CHUNK_LIMIT);
    chunks.forEach(function (chunk) {
      parts.push({ voice: false, url: buildTtsChunkUrl(chunk) });
    });
    parts.push({
      voice: true,
      url: buildVoiceClipUrl(
        isSupplement
          ? "audio/voice/end-supplement.mp3"
          : "audio/voice/end-drug.mp3"
      )
    });
    return parts;
  }

  function speakOnDemand(view, token, isAuto) {
    var status = document.getElementById("speech-status");
    if (!String(TTS_API_BASE || "").trim()) {
      if (!isAuto) speakWithBrowser(view.speechText, token);
      return;
    }
    var parts = buildHybridSpeechParts(view);
    if (!parts.length) {
      if (!isAuto) speakWithBrowser(view.speechText, token);
      return;
    }
    if (isAuto) {
      // 自动播放大概率会被浏览器拦截；按需语音等用户真正点一下再合成。
      if (status && !status.textContent) {
        status.textContent =
          "点一下“听语音播报”，小鲸鱼就按这条药的说明念给您听（首次播放现配几秒，之后秒开）。";
      }
      return;
    }
    var urls = parts.map(function (part) {
      return part.url;
    });
    state.speaking = true;
    setSpeakButton(true);
    if (status) status.textContent = "小鲸鱼正在准备这条药的语音，马上就好…";

    function clearPreload() {
      if (state.speechPreload) {
        try {
          state.speechPreload.pause();
        } catch (error) {}
        state.speechPreload = null;
      }
    }

    function prefetch(nextIndex) {
      if (nextIndex >= urls.length || !urls[nextIndex]) return;
      if (
        state.speechPreload &&
        state.speechPreload.getAttribute("data-chunk") === String(nextIndex)
      ) {
        return;
      }
      clearPreload();
      try {
        var pre = new Audio();
        pre.preload = "auto";
        pre.setAttribute("data-chunk", String(nextIndex));
        pre.src = urls[nextIndex];
        state.speechPreload = pre;
        pre.load();
      } catch (error) {}
    }

    function startChunk(i) {
      if (token !== state.speechToken) return;
      var audio;
      if (
        state.speechPreload &&
        state.speechPreload.getAttribute("data-chunk") === String(i)
      ) {
        audio = state.speechPreload;
        state.speechPreload = null;
      } else {
        audio = new Audio();
        try {
          audio.preload = "auto";
        } catch (error) {}
        audio.src = urls[i];
      }
      state.speechAudio = audio;
      var started = false;
      var failed = false;
      var loadTimer = null;
      function clearLoadTimer() {
        if (loadTimer) {
          clearTimeout(loadTimer);
          loadTimer = null;
        }
      }
      function scheduleLoadTimeout(ms) {
        clearLoadTimer();
        loadTimer = setTimeout(function () {
          if (token !== state.speechToken || started || failed) return;
          if (audio.readyState >= 2) {
            scheduleLoadTimeout(3000);
            return;
          }
          failAudio();
        }, ms);
      }
      function failAudio() {
        if (token !== state.speechToken || failed) return;
        failed = true;
        clearLoadTimer();
        try {
          audio.pause();
        } catch (error) {}
        if (state.speechAudio === audio) state.speechAudio = null;
        clearPreload();
        state.speaking = false;
        setSpeakButton(false);
        if (status) status.textContent = "这条语音暂时打不开，改用系统朗读。";
        speakWithBrowser(view.speechText, token);
      }
      audio.onplaying = function () {
        if (token !== state.speechToken) return;
        started = true;
        clearLoadTimer();
        setSpeakButton(true);
        if (status) {
          status.textContent = parts[i].voice
            ? "正在播放小鲸鱼语音，点一下可以停。"
            : urls.length > 1
              ? "正在播放小鲸鱼语音（第 " + (i + 1) + " / " + urls.length + " 段），点一下可以停。"
              : "正在播放小鲸鱼语音，点一下可以停。";
        }
        prefetch(i + 1);
      };
      audio.onwaiting = function () {
        if (token !== state.speechToken || !started) return;
        if (status) status.textContent = "正在缓冲小鲸鱼语音…";
      };
      audio.onended = function () {
        if (token !== state.speechToken) return;
        clearLoadTimer();
        if (i + 1 < urls.length) {
          startChunk(i + 1);
          return;
        }
        state.speechAudio = null;
        state.speaking = false;
        setSpeakButton(false);
        if (status) status.textContent = "朗读结束。";
      };
      audio.onerror = function () {
        failAudio();
      };
      var playPromise;
      try {
        playPromise = audio.play();
      } catch (error) {
        failAudio();
        return;
      }
      scheduleLoadTimeout(i === 0 ? 18000 : 12000);
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(function (error) {
          if (token !== state.speechToken) return;
          if (!started) {
            failAudio();
            return;
          }
          clearLoadTimer();
          state.speechAudio = null;
          state.speaking = false;
          setSpeakButton(false);
          if (status) status.textContent = "语音播放中断，请再点一下“听语音播报”。";
        });
      }
    }
    // 先预取正文第一段（现配合成要几秒），同时立刻播放本地原版开场一句。
    prefetch(1);
    startChunk(0);
  }

  function speakResult(isAuto) {
    var root = document.getElementById("result-root");
    var status = document.getElementById("speech-status");
    if (!root || !root.querySelector(".sections")) return;
    if (state.speaking) {
      if (isAuto) return;
      // 浏览器系统朗读没有 Audio 对象，点一下就是停止。
      if (!state.speechAudio) {
        stopSpeaking(true);
        return;
      }
      if (!state.speechAudio.paused) {
        // 已经真正播放起来时，点一下才是停止；还在加载/缓冲时不打断，让它继续加载。
        if (state.speechAudio.readyState >= 2) {
          stopSpeaking(true);
        } else if (status) {
          status.textContent = "正在加载小鲸鱼语音，稍等一下…";
        }
        return;
      }
      // paused=true 说明自动播放被拦截或播放被暂停，下面按用户这次点击重新开始。
    }
    stopSpeaking(false);
    var record = state.payload && state.payload.record;
    if (!record) return;
    var view =
      recordType(record) === "supplement"
        ? buildSupplementResult(record)
        : buildResult(record);
    var token = state.speechToken;
    var audioPath = String(record.speech_audio || "").trim();
    var sources = buildAudioSources(audioPath);
    if (sources.length) {
      var sourceIndex = 0;
      var startAudio = function () {
        var audio = new Audio(sources[sourceIndex]);
        try { audio.preload = "auto"; } catch (error) {}
        state.speechAudio = audio;
        state.speaking = true;
        setSpeakButton(false);
        if (status) status.textContent = "正在加载小鲸鱼语音…";
        var started = false;
        var failed = false;
        var loadTimer = null;
        var clearLoadTimer = function () {
          if (loadTimer) {
            clearTimeout(loadTimer);
            loadTimer = null;
          }
        };
        var failAudio = function () {
          if (token !== state.speechToken || failed) return;
          failed = true;
          clearLoadTimer();
          try { audio.pause(); } catch (error) {}
          sourceIndex += 1;
          if (state.speechAudio === audio) state.speechAudio = null;
          if (sourceIndex < sources.length) {
            startAudio();
            return;
          }
          state.speaking = false;
          setSpeakButton(false);
          if (isAuto) {
            if (status) status.textContent = "点上面的“听语音播报”，就能听小鲸鱼念。";
            return;
          }
          if (status) status.textContent = "这条语音暂时打不开，改用系统朗读。";
          speakWithBrowser(view.speechText, token);
        };
        var scheduleLoadTimeout = function (ms) {
          clearLoadTimer();
          loadTimer = setTimeout(function () {
            if (token !== state.speechToken || started || failed) return;
            if (audio.readyState >= 2) {
              scheduleLoadTimeout(2500);
              return;
            }
            failAudio();
          }, ms);
        };
        audio.onplaying = function () {
          if (token !== state.speechToken) return;
          started = true;
          clearLoadTimer();
          setSpeakButton(true);
          if (status) status.textContent = "正在播放小鲸鱼语音，点一下可以停。";
        };
        audio.onwaiting = function () {
          if (token !== state.speechToken || !started) return;
          if (status) status.textContent = "正在缓冲小鲸鱼语音…";
        };
        audio.onended = function () {
          if (token !== state.speechToken) return;
          clearLoadTimer();
          state.speechAudio = null;
          state.speaking = false;
          setSpeakButton(false);
          if (status) status.textContent = "朗读结束。";
        };
        audio.onerror = function () {
          failAudio();
        };
        var playPromise;
        try {
          playPromise = audio.play();
        } catch (error) {
          failAudio();
          return;
        }
        // 播放已开始但持续卡在加载中（例如 CDN 不通），超时自动切换下一个音源。
        scheduleLoadTimeout(6500);
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(function (error) {
            if (token !== state.speechToken) return;
            if (!started && isAuto && error && error.name === "NotAllowedError") {
              clearLoadTimer();
              state.speechAudio = null;
              state.speaking = false;
              setSpeakButton(false);
              if (status) status.textContent = "点上面的“听语音播报”，就能听小鲸鱼念。";
              return;
            }
            if (!started) {
              failAudio();
              return;
            }
            clearLoadTimer();
            state.speechAudio = null;
            state.speaking = false;
            setSpeakButton(false);
            if (status) status.textContent = "语音播放中断，请再点一下“听语音播报”。";
          });
        }
      };
      startAudio();
      return;
    }
    if (String(TTS_API_BASE || "").trim()) {
      speakOnDemand(view, token, isAuto);
      return;
    }
    if (isAuto) {
      state.speaking = false;
      setSpeakButton(false);
      return;
    }
    speakWithBrowser(view.speechText, token);
  }

  function saveBoxPhoto(file, id) {
    if (!file || !id) return;
    if (!/^image\//i.test(String(file.type || ""))) {
      window.alert("请选择图片文件。");
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      window.alert("照片不能超过 12MB，请重新拍一张。");
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var image = new Image();
      image.onload = function () {
        var max = 900;
        var scale = Math.min(1, max / Math.max(image.width, image.height));
        var canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        var context = canvas.getContext("2d");
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        function keepDraft(value) {
          var previous = state.boxPhotoDrafts[id];
          if (
            previous &&
            window.URL &&
            URL.revokeObjectURL &&
            /^blob:/i.test(previous)
          ) {
            URL.revokeObjectURL(previous);
          }
          state.boxPhotoDrafts[id] = value;
          // 换新照片时顺手删掉这个药以前存下的 dataURL，腾出配额。
          if (state.boxPhotos[id]) {
            delete state.boxPhotos[id];
            writeJsonStore(STORAGE_BOX_PHOTOS, state.boxPhotos);
          }
          render();
        }

        if (canvas.toBlob) {
          canvas.toBlob(
            function (blob) {
              if (!blob) {
                window.alert("照片处理失败，请换一张试试。");
                return;
              }
              keepDraft(URL.createObjectURL(blob));
            },
            "image/jpeg",
            0.82
          );
          return;
        }
        try {
          keepDraft(canvas.toDataURL("image/jpeg", 0.76));
        } catch (error) {
          window.alert("照片处理失败，请换一张试试。");
        }
      };
      image.onerror = function () {
        window.alert("照片读取失败，请换一张试试。");
      };
      image.src = String(reader.result || "");
    };
    reader.onerror = function () {
      window.alert("照片读取失败，请换一张试试。");
    };
    reader.readAsDataURL(file);
  }

  function handleAppInput(event) {
    var target = event.target;
    if (!target) return;
    if (target.id === "drug-name") state.query = target.value;
    if (target.id === "question") state.question = target.value;
    if (target.id === "symptom-text") state.symptom = target.value;
    if (target.classList && target.classList.contains("plan-time")) {
      var slot = Number(target.getAttribute("data-plan-slot"));
      state.planTimesDraft[slot] = target.value;
    }
  }

  function handleAppChange(event) {
    var target = event.target;
    if (!target) return;
    if (target.hasAttribute("data-box-photo-id")) {
      var photoId = target.getAttribute("data-box-photo-id");
      var photoFile = target.files && target.files[0];
      if (photoFile) saveBoxPhoto(photoFile, photoId);
      return;
    }
    if (target.hasAttribute("data-expiry-id")) {
      var expiryId = target.getAttribute("data-expiry-id");
      var expiryValue = String(target.value || "").trim();
      var item = state.cabinet.filter(function (entry) {
        return entry && entry.record && recordId(entry.record) === expiryId;
      })[0];
      if (item) {
        item.expiry = expiryValue;
        saveCabinet();
        render();
      }
      return;
    }
    if (target.id !== "plan-count") return;
    var current = Array.prototype.slice
      .call(document.querySelectorAll(".plan-time"))
      .map(function (input) {
        return input.value;
      });
    var nextCount = Number(target.value) || 1;
    var fallback = defaultPlanTimes((state.payload && state.payload.record) || {});
    state.planCount = nextCount;
    state.planTimesDraft = current.slice(0, nextCount);
    for (var i = state.planTimesDraft.length; i < nextCount; i += 1) {
      state.planTimesDraft.push(fallback[i] || "08:00");
    }
    render();
  }

  function handleAppClick(event) {
    syncInputs();

    var viewerImage = event.target.closest(
      '.package-photo img[data-package-image="true"]'
    );
    if (viewerImage) {
      openImageViewer(viewerImage);
      return;
    }

    var detailQuestionChip = event.target.closest("[data-detail-question]");
    if (detailQuestionChip) {
      var detailInput = document.getElementById("detail-question");
      if (detailInput) {
        detailInput.value = detailQuestionChip.getAttribute("data-detail-question") || "";
        detailInput.focus();
      }
      var detailForm = document.getElementById("detail-question-form");
      if (detailForm && detailForm.requestSubmit) detailForm.requestSubmit();
      return;
    }

    var popularShortcut = event.target.closest("[data-popular-id]");
    if (popularShortcut) {
      var popularRecord = findRecordById(
        popularShortcut.getAttribute("data-popular-id")
      );
      if (popularRecord) {
        var popularType = recordType(popularRecord);
        var currentFilter = productFilterValue();
        if (currentFilter !== "all" && currentFilter !== popularType) {
          state.productFilter = popularType;
        }
        state.mode = "drug";
        state.query = popularShortcut.getAttribute("data-drug-fill") || "";
        openRecord(popularRecord, "");
        return;
      }
    }

    var drugFill = event.target.closest("[data-drug-fill]");
    if (drugFill) {
      var fillName = drugFill.getAttribute("data-drug-fill") || "";
      state.mode = "drug";
      state.query = fillName;
      if (
        productFilterValue() !== "all" &&
        matchesForFilter(fillName, productFilterValue()).total === 0
      ) {
        state.productFilter = "all";
      }
      render();
      window.setTimeout(function () {
        var form = document.getElementById("search-form");
        if (form && form.requestSubmit) form.requestSubmit();
      }, 40);
      return;
    }

    var productFilter = event.target.closest("[data-product-filter]");
    if (productFilter) {
      state.productFilter = productFilter.getAttribute("data-product-filter") || "all";
      state.mode = "drug";
      render();
      return;
    }

    var fill = event.target.closest("[data-symptom-fill]");
    if (fill) {
      state.mode = "symptom";
      state.symptom = fill.getAttribute("data-symptom-fill") || "";
      render();
      window.setTimeout(focusSearch, 40);
      return;
    }

    var symptomExample = event.target.closest("[data-symptom-example]");
    if (symptomExample) {
      state.mode = "symptom";
      state.symptom = symptomExample.getAttribute("data-symptom-example") || "";
      render();
      window.setTimeout(function () {
        handleSymptom();
      }, 40);
      return;
    }

    var photoCandidate = event.target.closest("[data-photo-candidate]");
    if (photoCandidate) {
      var candidateName = photoCandidate.getAttribute("data-photo-candidate") || "";
      if (!candidateName) return;
      state.photo = "";
      state.photoOcr = emptyPhotoOcr();
      state.photoOcrToken += 1;
      state.question = "";
      state.query = candidateName;
      state.view = "home";
      render();
      var candidateForm = document.getElementById("search-form");
      var candidateInput = document.getElementById("drug-name");
      if (candidateInput) candidateInput.value = candidateName;
      if (candidateForm) candidateForm.requestSubmit();
      return;
    }

    var mode = event.target.closest("[data-mode]");
    if (mode) {
      state.mode = mode.getAttribute("data-mode") === "symptom" ? "symptom" : "drug";
      render();
      window.setTimeout(focusSearch, 40);
      return;
    }

    var person = event.target.closest("[data-person]");
    if (person) {
      state.person = person.getAttribute("data-person") || "成人";
      render();
      return;
    }

    var duration = event.target.closest("[data-duration]");
    if (duration) {
      state.duration = duration.getAttribute("data-duration") || "今天";
      render();
      return;
    }

    var questionChip = event.target.closest("[data-question]");
    if (questionChip) {
      var questionInput = document.getElementById("question");
      if (questionInput) {
        questionInput.value = questionChip.getAttribute("data-question") || "";
        state.question = questionInput.value;
        questionInput.focus();
      }
      return;
    }

    var target = event.target.closest("[data-action]");
    if (!target) return;
    var action = target.getAttribute("data-action");
    if (action === "retry") {
      loadData();
    } else if (action === "recent-symptom") {
      var recentSymptom = state.recentSymptom;
      if (recentSymptom && recentSymptom.text) {
        state.mode = "symptom";
        state.symptom = recentSymptom.text;
        state.person = recentSymptom.person || "成人";
        state.duration = recentSymptom.duration || "今天";
        var recentResult = triageSymptom(
          recentSymptom.text,
          state.person,
          state.duration
        );
        if (recentResult) {
          setView("symptom_result", { result: recentResult });
        } else {
          setView("home", null);
        }
      }
    } else if (action === "clear-recent") {
      state.recent = [];
      state.recentSymptom = null;
      saveRecent();
      writeJsonStore(STORAGE_RECENT_SYMPTOM, null);
      render();
    } else if (action === "cabinet") {
      setView("cabinet", null);
    } else if (action === "cabinet-open") {
      var cabinetId = target.getAttribute("data-id");
      var savedRecord =
        cabinetRecord(cabinetId) || findRecordById(cabinetId) || null;
      if (savedRecord) {
        openRecord(savedRecord, "");
      }
    } else if (action === "cabinet-remove") {
      var removeId = target.getAttribute("data-id");
      state.cabinet = state.cabinet.filter(function (item) {
        return !item.record || recordId(item.record) !== removeId;
      });
      saveCabinet();
      render();
    } else if (action === "save-cabinet") {
      var cabinetRecordItem = state.payload && state.payload.record;
      if (cabinetRecordItem && !isInCabinet(recordId(cabinetRecordItem))) {
        state.cabinet.push({
          record: cabinetRecordItem,
          saved_at: new Date().toISOString()
        });
        saveCabinet();
        render();
      }
    } else if (action === "category") {
      var categoryId = target.getAttribute("data-category");
      var category = ((state.data && state.data.categories) || []).filter(
        function (item) {
          return item.id === categoryId;
        }
      )[0];
      if (category) {
        var categoryMatches = categoryRecordsFor(categoryId);
        var categoryPhotoTotal = categoryMatches.filter(function (record) {
          return savedBoxPhoto(record) || realImageFor(record);
        }).length;
        var categoryPayload = {
          category: category,
          total: categoryMatches.length,
          photoTotal: categoryPhotoTotal,
          limit: CATEGORY_PAGE_SIZE,
          matches: categoryMatches.slice(0, CATEGORY_PAGE_SIZE)
        };
        setView("category", categoryPayload);
        hydrateListDetails(categoryPayload.matches, function () {
          return state.view === "category" && state.payload === categoryPayload;
        });
        return;
      }
    } else if (action === "category-more") {
      var morePayload = state.payload;
      if (!morePayload || state.view !== "category") return;
      var moreList = categoryRecordsFor(morePayload.category && morePayload.category.id);
      var currentCount = (morePayload.matches || []).length;
      var nextCount = Math.min(moreList.length, currentCount + CATEGORY_PAGE_SIZE);
      morePayload.total = moreList.length;
      morePayload.matches = moreList.slice(0, nextCount);
      morePayload.limit = nextCount;
      state.listDetailFailed = false;
      render();
      hydrateListDetails(morePayload.matches, function () {
        return state.view === "category" && state.payload === morePayload;
      });
      return;
    } else if (action === "list-retry-detail") {
      var retryPayload = state.payload;
      if (!retryPayload) return;
      var retryRecords = retryPayload.matches || [];
      state.listDetailFailed = false;
      render();
      hydrateListDetails(retryRecords, function () {
        return state.payload === retryPayload;
      });
      return;
    } else if (action === "plan") {
      var planRecord = state.payload && state.payload.record;
      if (planRecord) {
        var existingPlan = planFor(recordId(planRecord));
        state.planCount = existingPlan
          ? existingPlan.times.length
          : defaultPlanTimes(planRecord).length;
        state.planTimesDraft = existingPlan
          ? existingPlan.times.slice()
          : defaultPlanTimes(planRecord);
        setView("plan", { record: planRecord });
      }
    } else if (action === "plan-open") {
      var planId = target.getAttribute("data-id");
      var savedPlan = state.plans[planId];
      if (savedPlan) {
        var planRecordForView =
          savedPlan.record || findRecordById(planId) || {
            drug_id: planId,
            drug_name: savedPlan.name,
            strength: savedPlan.strength || "",
            product_type: "drug"
          };
        state.planCount = savedPlan.times.length;
        state.planTimesDraft = savedPlan.times.slice();
        setView("plan", { record: planRecordForView });
      }
    } else if (action === "take-dose") {
      var doseId = target.getAttribute("data-id");
      var doseTime = target.getAttribute("data-time");
      var plan = state.plans[doseId];
      if (plan && doseTime) {
        var day = dateKey();
        plan.taken = plan.taken || {};
        var taken = plan.taken[day] || [];
        if (taken.indexOf(doseTime) === -1) {
          taken.push(doseTime);
        } else {
          taken = taken.filter(function (item) {
            return item !== doseTime;
          });
        }
        plan.taken[day] = taken;
        savePlans();
        render();
      }
    } else if (action === "save-plan") {
      var planRecordToSave = state.payload && state.payload.record;
      if (planRecordToSave) {
        var slots = Array.prototype.slice
          .call(document.querySelectorAll(".plan-time"))
          .map(function (input) {
            return String(input.value || "").trim();
          })
          .filter(Boolean);
        var dayCount = Number(
          (document.getElementById("plan-days") || {}).value || 3
        );
        if (!slots.length) {
          window.alert("请至少填一个服药时间。");
          return;
        }
        var idToSave = recordId(planRecordToSave);
        var oldPlan = state.plans[idToSave] || {};
        var remindBox = document.getElementById("plan-remind");
        var remindOn = remindBox ? remindBox.checked : true;
        if (remindOn && window.Notification && window.Notification.permission === "default") {
          try {
            window.Notification.requestPermission();
          } catch (error) {
            // 老 WebView 不支持通知权限，页面内横幅仍然可用。
          }
        }
        state.plans[idToSave] = {
          id: idToSave,
          name: recordName(planRecordToSave),
          strength: planRecordToSave.strength || "",
          times: slots,
          remind: remindOn,
          days: dayCount,
          start: oldPlan.start || dateKey(),
          taken: oldPlan.taken || {},
          record: planRecordToSave
        };
        savePlans();
        state.planCount = slots.length;
        state.planTimesDraft = slots;
        setView("home", null);
      }
    } else if (action === "remove-plan") {
      var planRemoveId = target.getAttribute("data-id");
      if (planRemoveId && state.plans[planRemoveId]) {
        delete state.plans[planRemoveId];
        savePlans();
        setView("home", null);
      }
    } else if (action === "card") {
      if (state.payload && state.payload.record) {
        setView("card", { record: state.payload.record });
      }
    } else if (action === "print-card") {
      window.print();
    } else if (action === "print-detail") {
      window.print();
    } else if (action === "export-calendar") {
      var exportId = target.getAttribute("data-id");
      var exportPlan = state.plans[exportId];
      if (exportPlan) {
        downloadIcs([exportPlan], "medguide-" + dateKey() + ".ics");
      }
    } else if (action === "export-all-calendar") {
      var exportPlans = activePlans();
      if (!exportPlans.length) {
        window.alert("现在没有进行中的用药计划。");
        return;
      }
      downloadIcs(exportPlans, "medguide-all-" + dateKey() + ".ics");
    } else if (action === "copy-card") {
      var copySource = document.getElementById("card-copy-text");
      if (copySource) {
        var copyText = copySource.value;
        var done = function () {
          target.textContent = "已复制";
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(copyText).then(done, function () {
            copySource.select();
            document.execCommand("copy");
            done();
          });
        } else {
          copySource.select();
          document.execCommand("copy");
          done();
        }
      }
    } else if (action === "back") {
      goBack();
    } else if (action === "symptom-reset") {
      state.mode = "symptom";
      state.symptom = "";
      setView("home", null);
      window.setTimeout(focusSearch, 80);
    } else if (action === "symptom-handoff") {
      setView("handoff", { symptom: true });
    } else if (action === "remove-box-photo") {
      var boxPhotoId = target.getAttribute("data-id");
      if (!boxPhotoId) return;
      if (state.boxPhotoDrafts[boxPhotoId]) {
        var draftUrl = state.boxPhotoDrafts[boxPhotoId];
        if (window.URL && URL.revokeObjectURL && /^blob:/i.test(draftUrl)) {
          URL.revokeObjectURL(draftUrl);
        }
        delete state.boxPhotoDrafts[boxPhotoId];
        render();
        return;
      }
      if (state.boxPhotos[boxPhotoId]) {
        delete state.boxPhotos[boxPhotoId];
        writeJsonStore(STORAGE_BOX_PHOTOS, state.boxPhotos);
        render();
      }
    } else if (action === "multi-select") {
      var multiIndex = Number(target.getAttribute("data-index"));
      var multiGroup =
        state.payload &&
        state.payload.groups &&
        state.payload.groups[multiIndex];
      if (multiGroup && multiGroup.matches && multiGroup.matches.length) {
        setView("selection", {
          matches: multiGroup.matches,
          total: multiGroup.total,
          question: (state.payload && state.payload.question) || ""
        });
      }
    } else if (action === "select") {
      var id = target.getAttribute("data-id");
      var matches = (state.payload && state.payload.matches) || [];
      var record = matches.filter(function (item) {
        return recordId(item) === id;
      })[0];
      if (record) {
        var question = (state.payload && state.payload.question) || "";
        openRecord(record, question);
      }
    } else if (action === "retry-detail") {
      var pending = state.payload || {};
      if (pending.record) {
        openRecord(pending.record, pending.question);
      }
    } else if (action === "cancel-detail") {
      state.detailToken += 1;
      state.detailLoading = false;
      state.detailLoadingName = "";
      render();
    } else if (action === "search-other-filter") {
      state.productFilter = target.getAttribute("data-filter") || "all";
      state.mode = "drug";
      if (state.payload && state.payload.query) {
        state.query = state.payload.query;
      }
      setView("home", null);
      window.setTimeout(function () {
        var switchForm = document.getElementById("search-form");
        if (switchForm && switchForm.requestSubmit) switchForm.requestSubmit();
      }, 80);
      return;
    } else if (action === "handoff") {
      setView("handoff", {
        record: state.payload && state.payload.record
      });
    } else if (action === "speak") {
      speakResult();
    } else if (action === "large") {
      state.large = !state.large;
      try {
        window.localStorage.setItem(STORAGE_LARGE, state.large ? "1" : "0");
      } catch (error) {
        // 存不下也不影响本次切换。
      }
      var root = document.getElementById("result-root");
      if (root) root.classList.toggle("large-text", state.large);
      var largeButtons = document.querySelectorAll('[data-action="large"]');
      for (var i = 0; i < largeButtons.length; i += 1) {
        var largeButton = largeButtons[i];
        largeButton.setAttribute(
          "aria-pressed",
          state.large ? "true" : "false"
        );
        if (largeButton.classList.contains("tool")) {
          largeButton.innerHTML =
            icon("type") + (state.large ? "关闭大字" : "大字");
        }
      }
    } else if (action === "clear-photo") {
      state.photo = "";
      state.photoOcr = emptyPhotoOcr();
      state.photoOcrToken += 1;
      render();
    } else if (action === "photo-ocr") {
      state.photoOcrToken += 1;
      runPhotoOcr(state.photoOcrToken);
    }
  }

  function bindEvents() {
    var form = document.getElementById("search-form");
    if (form) {
      form.onsubmit = handleSearch;
    }

    var detailQuestionForm = document.getElementById("detail-question-form");
    if (detailQuestionForm) {
      detailQuestionForm.onsubmit = handleDetailQuestion;
    }

    var photoInput = document.getElementById("photo-input");
    if (photoInput) {
      photoInput.onchange = function () {
        var file = photoInput.files && photoInput.files[0];
        if (!file) return;
        if (file.size > 8 * 1024 * 1024) {
          window.alert("图片不能超过 8MB，请重新拍一张。");
          return;
        }
        var reader = new FileReader();
        reader.onload = function () {
          state.photo = String(reader.result || "");
          state.photoOcr = emptyPhotoOcr();
          state.photoOcrToken += 1;
          var token = state.photoOcrToken;
          render();
          runPhotoOcr(token);
        };
        reader.readAsDataURL(file);
      };
    }

    var app = document.getElementById("app");
    if (!app) return;
    app.onclick = handleAppClick;
    app.oninput = handleAppInput;
    app.onchange = handleAppChange;
  }

  var imageViewer = {
    root: null,
    stage: null,
    img: null,
    title: null,
    scale: 1,
    x: 0,
    y: 0,
    pointers: {},
    pinch: null,
    drag: null,
    lastFocus: null
  };

  function viewerPointers() {
    return Object.keys(imageViewer.pointers).map(function (key) {
      return imageViewer.pointers[key];
    });
  }

  function viewerPointerDistance() {
    var points = viewerPointers();
    if (points.length < 2) return 0;
    var dx = points[0].x - points[1].x;
    var dy = points[0].y - points[1].y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function viewerPointerMidpoint() {
    var points = viewerPointers();
    return {
      x: (points[0].x + points[1].x) / 2,
      y: (points[0].y + points[1].y) / 2
    };
  }

  function clampViewerScale(value) {
    return Math.max(1, Math.min(5, value));
  }

  function clampViewerPan() {
    if (!imageViewer.stage || !imageViewer.img) return;
    var maxX = Math.max(
      0,
      (imageViewer.img.offsetWidth * imageViewer.scale -
        imageViewer.stage.clientWidth) /
        2
    );
    var maxY = Math.max(
      0,
      (imageViewer.img.offsetHeight * imageViewer.scale -
        imageViewer.stage.clientHeight) /
        2
    );
    imageViewer.x = Math.max(-maxX, Math.min(maxX, imageViewer.x));
    imageViewer.y = Math.max(-maxY, Math.min(maxY, imageViewer.y));
  }

  function applyViewerTransform() {
    if (!imageViewer.img) return;
    clampViewerPan();
    imageViewer.img.style.transform =
      "translate3d(" +
      imageViewer.x +
      "px," +
      imageViewer.y +
      "px,0) scale(" +
      imageViewer.scale +
      ")";
    imageViewer.stage.setAttribute(
      "data-zoomed",
      imageViewer.scale > 1.01 ? "true" : "false"
    );
  }

  function resetImageViewer() {
    imageViewer.scale = 1;
    imageViewer.x = 0;
    imageViewer.y = 0;
    applyViewerTransform();
  }

  function zoomImageViewerAt(nextScale, clientX, clientY) {
    if (!imageViewer.stage) return;
    var scale = clampViewerScale(nextScale);
    if (Math.abs(scale - imageViewer.scale) < 0.001) return;
    if (scale === 1) {
      resetImageViewer();
      return;
    }
    var rect = imageViewer.stage.getBoundingClientRect();
    var centerX = rect.left + rect.width / 2;
    var centerY = rect.top + rect.height / 2;
    var pointX = clientX - centerX;
    var pointY = clientY - centerY;
    var ratio = scale / imageViewer.scale;
    imageViewer.x = pointX - (pointX - imageViewer.x) * ratio;
    imageViewer.y = pointY - (pointY - imageViewer.y) * ratio;
    imageViewer.scale = scale;
    applyViewerTransform();
  }

  function zoomImageViewerCenter(factor) {
    if (!imageViewer.stage) return;
    var rect = imageViewer.stage.getBoundingClientRect();
    zoomImageViewerAt(
      imageViewer.scale * factor,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2
    );
  }

  function bindImageViewer() {
    if (imageViewer.root) return;
    var root = document.createElement("div");
    root.className = "image-viewer";
    root.hidden = true;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "药盒图查看");
    root.innerHTML =
      '<div class="image-viewer-bar">' +
      '<strong class="image-viewer-title">药盒图</strong>' +
      '<div class="image-viewer-actions">' +
      '<button type="button" data-viewer="zoom-out" aria-label="缩小">−</button>' +
      '<button type="button" data-viewer="reset" aria-label="恢复全图">复位</button>' +
      '<button type="button" data-viewer="zoom-in" aria-label="放大">＋</button>' +
      '<button type="button" data-viewer="close" aria-label="关闭">关闭</button>' +
      "</div></div>" +
      '<div class="image-viewer-stage"><span class="image-viewer-loading">图片加载中…</span><img alt="" /></div>' +
      '<p class="image-viewer-hint">双指缩放 · 双击放大 · 放大后拖动查看</p>';
    document.body.appendChild(root);
    imageViewer.root = root;
    imageViewer.stage = root.querySelector(".image-viewer-stage");
    imageViewer.img = root.querySelector(".image-viewer-stage img");
    imageViewer.title = root.querySelector(".image-viewer-title");

    imageViewer.img.addEventListener("load", function () {
      root.classList.remove("is-loading", "is-error");
      resetImageViewer();
    });

    imageViewer.img.addEventListener("error", function () {
      root.classList.remove("is-loading");
      root.classList.add("is-error");
      var loading = root.querySelector(".image-viewer-loading");
      if (loading) loading.textContent = "图片打不开，请关掉重试";
    });

    root.addEventListener("click", function (event) {
      var button = event.target.closest("[data-viewer]");
      if (!button) return;
      var action = button.getAttribute("data-viewer");
      if (action === "close") {
        closeImageViewer();
      } else if (action === "zoom-in") {
        zoomImageViewerCenter(1.4);
      } else if (action === "zoom-out") {
        zoomImageViewerCenter(1 / 1.4);
      } else if (action === "reset") {
        resetImageViewer();
      }
    });

    imageViewer.stage.addEventListener(
      "wheel",
      function (event) {
        event.preventDefault();
        zoomImageViewerAt(
          imageViewer.scale * Math.exp(-event.deltaY * 0.0022),
          event.clientX,
          event.clientY
        );
      },
      { passive: false }
    );

    imageViewer.stage.addEventListener("pointerdown", function (event) {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      event.preventDefault();
      imageViewer.pointers[event.pointerId] = {
        x: event.clientX,
        y: event.clientY
      };
      try {
        imageViewer.stage.setPointerCapture(event.pointerId);
      } catch (error) {
        // 某些浏览器不支持指针捕获，不影响基本拖动。
      }
      var count = viewerPointers().length;
      if (count === 1) {
        imageViewer.drag = {
          startX: event.clientX,
          startY: event.clientY,
          x: imageViewer.x,
          y: imageViewer.y
        };
      } else if (count === 2) {
        imageViewer.drag = null;
        imageViewer.pinch = {
          distance: viewerPointerDistance(),
          scale: imageViewer.scale
        };
      }
    });

    imageViewer.stage.addEventListener("pointermove", function (event) {
      if (!imageViewer.pointers[event.pointerId]) return;
      imageViewer.pointers[event.pointerId] = {
        x: event.clientX,
        y: event.clientY
      };
      var count = viewerPointers().length;
      if (count >= 2 && imageViewer.pinch) {
        var distance = viewerPointerDistance();
        if (imageViewer.pinch.distance > 0 && distance > 0) {
          var midpoint = viewerPointerMidpoint();
          zoomImageViewerAt(
            imageViewer.pinch.scale * (distance / imageViewer.pinch.distance),
            midpoint.x,
            midpoint.y
          );
        }
        return;
      }
      if (count === 1 && imageViewer.drag && imageViewer.scale > 1) {
        imageViewer.x =
          imageViewer.drag.x + (event.clientX - imageViewer.drag.startX);
        imageViewer.y =
          imageViewer.drag.y + (event.clientY - imageViewer.drag.startY);
        applyViewerTransform();
      }
    });

    function endViewerPointer(event) {
      delete imageViewer.pointers[event.pointerId];
      var remaining = viewerPointers();
      if (remaining.length < 2) imageViewer.pinch = null;
      if (remaining.length === 1) {
        imageViewer.drag = {
          startX: remaining[0].x,
          startY: remaining[0].y,
          x: imageViewer.x,
          y: imageViewer.y
        };
      } else if (!remaining.length) {
        imageViewer.drag = null;
      }
    }

    imageViewer.stage.addEventListener("pointerup", endViewerPointer);
    imageViewer.stage.addEventListener("pointercancel", endViewerPointer);

    imageViewer.stage.addEventListener("dblclick", function (event) {
      event.preventDefault();
      if (imageViewer.scale > 1.05) {
        resetImageViewer();
      } else {
        zoomImageViewerAt(2.6, event.clientX, event.clientY);
      }
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !imageViewer.root.hidden) {
        closeImageViewer();
      }
    });

    window.addEventListener("resize", function () {
      if (!imageViewer.root.hidden) applyViewerTransform();
    });
  }

  function openImageViewer(image) {
    bindImageViewer();
    imageViewer.lastFocus = document.activeElement;
    imageViewer.root.classList.remove("is-error");
    imageViewer.root.classList.add("is-loading");
    var loading = imageViewer.root.querySelector(".image-viewer-loading");
    if (loading) loading.textContent = "图片加载中…";
    imageViewer.img.src = image.currentSrc || image.src;
    imageViewer.img.alt = image.alt || "药盒图";
    imageViewer.title.textContent = image.alt
      ? image.alt.replace(/药盒图$/, " · 药盒图")
      : "药盒图";
    imageViewer.root.hidden = false;
    document.body.classList.add("viewer-open");
    resetImageViewer();
    window.requestAnimationFrame(function () {
      resetImageViewer();
      var closeButton = imageViewer.root.querySelector('[data-viewer="close"]');
      if (closeButton) closeButton.focus();
    });
  }

  function closeImageViewer() {
    if (!imageViewer.root) return;
    imageViewer.root.hidden = true;
    document.body.classList.remove("viewer-open");
    imageViewer.pointers = {};
    imageViewer.pinch = null;
    imageViewer.drag = null;
    if (imageViewer.lastFocus && imageViewer.lastFocus.focus) {
      imageViewer.lastFocus.focus();
    }
  }

  document.addEventListener(
    "error",
    function (event) {
      var image = event.target;
      if (
        !image ||
        image.tagName !== "IMG" ||
        image.getAttribute("data-package-image") !== "true"
      ) {
        return;
      }
      image.hidden = true;
      var wrapper = image.closest(".package-photo, .choice-photo");
      if (wrapper) wrapper.classList.add("is-broken");
    },
    true
  );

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
    var restoredPayload = state.payload;
    if (
      restoredPayload &&
      (state.view === "category" || state.view === "selection" || state.view === "multi") &&
      Array.isArray(restoredPayload.matches)
    ) {
      hydrateListDetails(restoredPayload.matches, function () {
        return state.payload === restoredPayload;
      });
    }
  });

  window.addEventListener("online", function () {
    if (!state.data) loadData();
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stopSpeaking(false);
  });

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("./sw.js").catch(function () {
        // 注册失败不影响在线使用。
      });
    });
  }

  var INSTALL_DISMISS_KEY = "medguide_install_dismissed_v1";
  var INSTALL_VISIT_KEY = "medguide_visit_count_v1";
  var deferredInstallPrompt = null;

  function isStandaloneMode() {
    return (
      (window.matchMedia &&
        window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true
    );
  }

  function isIosDevice() {
    return /iphone|ipad|ipod/i.test(window.navigator.userAgent);
  }

  function readVisitCount() {
    try {
      return Number(window.localStorage.getItem(INSTALL_VISIT_KEY) || 0) || 0;
    } catch (error) {
      return 0;
    }
  }

  function bumpVisitCount() {
    try {
      window.localStorage.setItem(
        INSTALL_VISIT_KEY,
        String(readVisitCount() + 1)
      );
    } catch (error) {
      // 记录失败不影响使用。
    }
  }

  function installDismissed() {
    try {
      return window.localStorage.getItem(INSTALL_DISMISS_KEY) === "1";
    } catch (error) {
      return false;
    }
  }

  function dismissInstallBar() {
    try {
      window.localStorage.setItem(INSTALL_DISMISS_KEY, "1");
    } catch (error) {
      // 记录失败不影响关闭。
    }
    var bar = document.getElementById("install-bar");
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  }

  function showInstallBar() {
    if (document.getElementById("install-bar")) return;
    if (isStandaloneMode() || installDismissed()) return;
    if (readVisitCount() < 2) return;
    if (!deferredInstallPrompt && !isIosDevice()) return;

    var bar = document.createElement("div");
    bar.className = "install-bar";
    bar.id = "install-bar";
    bar.innerHTML =
      '<div class="install-copy"><strong>添加到主屏幕</strong><span>' +
      (isIosDevice()
        ? "点底部分享按钮 → 添加到主屏幕，下次一点就开"
        : "下次一点就开，不用每次找网址") +
      '</span></div><button type="button" class="install-action">' +
      (isIosDevice() ? "知道了" : "添加") +
      '</button><button type="button" class="install-close" aria-label="关闭">×</button>';
    document.body.appendChild(bar);

    var action = bar.querySelector(".install-action");
    var close = bar.querySelector(".install-close");
    if (close) close.addEventListener("click", dismissInstallBar);
    if (action) {
      action.addEventListener("click", function () {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          deferredInstallPrompt.userChoice.then(function (choice) {
            if (choice && choice.outcome === "accepted") dismissInstallBar();
            deferredInstallPrompt = null;
          });
        } else {
          dismissInstallBar();
        }
      });
    }
  }

  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    deferredInstallPrompt = event;
    showInstallBar();
  });

  window.addEventListener("appinstalled", dismissInstallBar);

  var doseRemindedKeys = [];

  function showDoseBanner(text) {
    var el = document.getElementById("dose-reminder");
    if (!el) {
      el = document.createElement("div");
      el.id = "dose-reminder";
      el.setAttribute("role", "status");
      el.style.cssText =
        "position:fixed;left:12px;right:12px;top:12px;z-index:9999;background:#24533a;color:#fff;padding:14px 16px;border-radius:14px;box-shadow:0 8px 24px rgba(0,0,0,.22);font-size:16px;line-height:1.5;";
      document.body.appendChild(el);
    }
    el.textContent = text;
    window.setTimeout(function () {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }, 30000);
  }

  function fireDoseReminder(plan, hhmm) {
    var name = String((plan && plan.name) || "药");
    var message = "该吃" + name + "啦，约定的时间是 " + hhmm + "。慢慢来，先喝口温水。";
    showDoseBanner(message);
    try {
      var audio = new Audio("audio/remind/drug-time.mp3");
      var promise = audio.play();
      if (promise && typeof promise.catch === "function") promise.catch(function () {});
    } catch (error) {
      // 浏览器拦截自动播放时，横幅和通知仍然会提醒。
    }
    if (window.Notification && window.Notification.permission === "granted") {
      try {
        new Notification("该吃" + name + "啦", { body: message });
      } catch (error) {
        // 部分 WebView 不支持构造通知，忽略。
      }
    }
  }

  function checkDoseReminders() {
    if (!state.plans || typeof state.plans !== "object") return;
    var now = new Date();
    var hhmm =
      ("0" + now.getHours()).slice(-2) + ":" + ("0" + now.getMinutes()).slice(-2);
    var day = dateKey();
    Object.keys(state.plans).forEach(function (id) {
      var plan = state.plans[id];
      if (!plan || plan.remind === false) return;
      var times = plan.times || [];
      if (times.indexOf(hhmm) === -1) return;
      if (plan.start && day < String(plan.start)) return;
      var key = id + "|" + day + "|" + hhmm;
      if (doseRemindedKeys.indexOf(key) !== -1) return;
      doseRemindedKeys.push(key);
      fireDoseReminder(plan, hhmm);
    });
  }

  window.setInterval(checkDoseReminders, 20000);
  window.setTimeout(checkDoseReminders, 3000);

  bumpVisitCount();
  if (!isStandaloneMode() && (deferredInstallPrompt || isIosDevice())) {
    window.setTimeout(showInstallBar, 2500);
  }
  history.replaceState({ view: "home", payload: null }, "");
  loadData();
})();













