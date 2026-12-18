import { APP_CONFIG } from "../api/firebase-config.js";
import {
  listFacilities,
  listFormDefinitions,
  getFormDefinition,
  getPublicCounter,
  submitPublicResponse
} from "../api/db.js";
import {
  esc,
  sanitizeText,
  encryptPIIFields,
  evaluateFormula,
  generateMathChallenge
} from "../api/security.js";
import {
  STATES,
  CLINICAL_SERVICES
} from "./master-data.js";
import {
  applyPreferences,
  toggleTheme,
  showToast,
  openModal,
  closeModal,
  createSignaturePad,
  getCrestMarkup
} from "./auth-guard.js";

const EMOJIS = ["😠", "🙁", "😐", "🙂", "😄"];

const STATE_ALIASES = {
  "w.p. kuala lumpur (hkl-hta-ipr)": "WP Kuala Lumpur & Putrajaya",
  "w.p. putrajaya (ikn)": "WP Kuala Lumpur & Putrajaya",
  "jkwpkl&p": "WP Kuala Lumpur & Putrajaya",
  "w.p. labuan": "WP Labuan"
};

const TRANSLATIONS = {
  en: {
    title: "Malaysia Patient Satisfaction Questionnaire (MyPSQ)",
    subtitle: "Ministry of Health Malaysia · Public Patient Experience Feedback",
    langLabel: "Language:",
    printBtn: "Print",
    resetBtn: "Reset",
    submitBtn: "Submit Feedback",
    sendingBtn: "Submitting...",
    waitBtn: "Please wait {s}s...",
    closeBtn: "Close",
    statePlaceholder: "— Select State —",
    hospitalPlaceholder: "— Select Hospital / Facility —",
    servicePlaceholder: "— Select Clinical Department / Service —",
    selectStateErr: "Please select a State.",
    selectHospitalErr: "Please select a Hospital / Facility.",
    selectServiceErr: "Please select a Clinical Department / Service.",
    captchaErr: "Incorrect anti-bot verification answer. Please try again.",
    submitSuccessMsg: "Thank you! Your feedback has been recorded securely and the form has been reset.",
    submitErrorMsg: "Unable to submit feedback right now. Please verify your internet connection and try again.",
    quotaLabel: "Location Submissions:",
    quotaBlocked: "Submission quota for this facility and patient type has been reached (501+ responses).",
    notAnswered: "Not answered",
    notProvided: "Not provided",
    noneText: "None",
    scoreLabel: "Score",
    commentLabel: "Comment",
    taggedInfraLabel: "Selected Infrastructure",
    captchaLabel: "Security Check — What is",
    introHtml: "<ul><li>All questions in this survey refer to your most recent healthcare service experience.</li><li>If completed by a family member, guardian, or representative, please answer from the patient's perspective.</li></ul>",
    demographicsTitle: "Section A: Demographic Information",
    stateLabel: "State",
    hospitalLabel: "Hospital / Facility",
    genderLabel: "Gender",
    ageLabel: "Age Group",
    ethnicityLabel: "Ethnicity",
    maritalStatusLabel: "Marital Status",
    educationLabel: "Highest Education Level",
    occupationLabel: "Occupational Status",
    genderOptions: { male: "Male", female: "Female" },
    ageOptions: { a: "≤ 17 years", b: "18 - 30 years", c: "31 - 40 years", d: "41 - 50 years", e: "51 - 60 years", f: "≥ 61 years" },
    ethnicityOptions: { malay: "Malay", chinese: "Chinese", indian: "Indian", sabah: "Sabah Bumiputera", sarawak: "Sarawak Bumiputera", others: "Others" },
    maritalStatusOptions: { married: "Married", single: "Single", divorced_widowed: "Divorced / Widowed" },
    educationOptions: { none: "No Formal Education", primary: "Primary School", secondary: "Secondary School", tertiary: "Certificate, Diploma, Degree & above" },
    occupationOptions: { gov: "Government", private: "Private", self: "Self-employed", unemployed: "Unemployed", student: "Student", retired: "Retired", housewife: "Homemaker", others: "Others" },
    contextTitle: "Section B: Treatment Context",
    treatmentLocationLabel: "Treatment Category (specify ward / clinic if applicable)",
    treatmentLocationOptions: { inpatient: "Inpatient", outpatient: "Outpatient" },
    detailPlaceholder: "e.g. Ward 5C / Medical Clinic",
    serviceLocationLabel: "Primary Department / Service Evaluated",
    mypsqTitle: "Section C: Service Quality Evaluation (MyPSQ)",
    scale: ["Strongly Disagree", "Disagree", "Neutral", "Agree", "Strongly Agree"],
    questions: [
      "1. I am satisfied with the quality of medical service received.",
      "2. I am satisfied with the competence of health personnel and the thoroughness of the examination provided.",
      "3. I am satisfied with the care provided by health personnel (respectful attitude, concern, and without discrimination).",
      "4. I am satisfied with the health personnel's explanation and their willingness to listen to me.",
      "5. I am satisfied with the cost of treatment and feel it is reasonable.",
      "6. I am satisfied with the time spent by health personnel to treat me.",
      "7. I am satisfied with the appointment, waiting time, and access to health services."
    ],
    commentsTitle: "Comments & Suggestions on Treatment and Service Experience",
    commentsPlaceholder: "Share any suggestions or areas for improvement...",
    appraisalTitle: "Positive Experience or Staff Appreciation",
    appraisalPlaceholder: "Share a positive experience or commendation...",
    facilitiesTitle: "Section D: Infrastructure & Amenities Evaluation",
    facilitiesQuestion: "How satisfied are you with the infrastructure and amenities provided (parking, waiting area, toilets, lobby)?",
    facilitiesScale: ["Strongly Dissatisfied", "Dissatisfied", "Neutral", "Satisfied", "Strongly Satisfied"],
    facilitiesTags: ["Car Park", "Waiting Area", "Toilet", "Lobby", "Cafe/Cafeteria", "Signage", "Prayer Room", "Ward", "Clinic", "Lift/Elevator", "Others"],
    facilitiesCommentLabel: "Select one or more relevant amenities and share any comments below:",
    facilitiesPlaceholder: "Optional comments regarding facility infrastructure...",
    modalTitle: "Feedback Receipt Summary",
    footer: "Ministry of Health Malaysia · MyQ-Core Public Feedback Portal (Simplified PSQ-18)"
  },
  ms: {
    title: "Borang Soal Selidik Kepuasan Pesakit Malaysia (MyPSQ)",
    subtitle: "Kementerian Kesihatan Malaysia · Maklum Balas Pengalaman Pesakit",
    langLabel: "Bahasa:",
    printBtn: "Cetak",
    resetBtn: "Set Semula",
    submitBtn: "Hantar Maklum Balas",
    sendingBtn: "Menghantar...",
    waitBtn: "Sila tunggu {s} saat...",
    closeBtn: "Tutup",
    statePlaceholder: "— Pilih Negeri —",
    hospitalPlaceholder: "— Pilih Hospital / Fasiliti —",
    servicePlaceholder: "— Pilih Jabatan / Perkhidmatan —",
    selectStateErr: "Sila pilih Negeri.",
    selectHospitalErr: "Sila pilih Hospital / Fasiliti.",
    selectServiceErr: "Sila pilih Jabatan / Perkhidmatan.",
    captchaErr: "Jawapan pengesahan keselamatan tidak tepat. Sila cuba lagi.",
    submitSuccessMsg: "Terima kasih! Maklum balas anda berjaya dihantar dan borang telah diset semula.",
    submitErrorMsg: "Maaf, ralat berlaku semasa menghantar borang. Sila semak sambungan internet dan cuba lagi.",
    quotaLabel: "Bilangan Penghantaran:",
    quotaBlocked: "Penghantaran disekat kerana kuota lokasi ini telah dicapai (501 atau lebih penghantaran).",
    notAnswered: "Tidak dijawab",
    notProvided: "Tidak dinyatakan",
    noneText: "Tiada",
    scoreLabel: "Skor",
    commentLabel: "Komen",
    taggedInfraLabel: "Infrastruktur Dipilih",
    captchaLabel: "Pengesahan Anti-Bot — Berapakah",
    introHtml: "<ul><li>Semua soalan dalam borang ini merujuk kepada pengalaman perkhidmatan kesihatan anda yang terkini.</li><li>Jika borang ini diisi oleh waris/wakil/penjaga pesakit, maklumat hendaklah merujuk kepada pengalaman pesakit.</li></ul>",
    demographicsTitle: "Bahagian A: Maklumat Demografi",
    stateLabel: "Negeri",
    hospitalLabel: "Hospital / Fasiliti",
    genderLabel: "Jantina",
    ageLabel: "Kumpulan Umur",
    ethnicityLabel: "Bangsa",
    maritalStatusLabel: "Status Perkahwinan",
    educationLabel: "Tahap Pendidikan Tertinggi",
    occupationLabel: "Status Pekerjaan",
    genderOptions: { male: "Lelaki", female: "Perempuan" },
    ageOptions: { a: "≤ 17 tahun", b: "18 - 30 tahun", c: "31 - 40 tahun", d: "41 - 50 tahun", e: "51 - 60 tahun", f: "≥ 61 tahun" },
    ethnicityOptions: { malay: "Melayu", chinese: "Cina", indian: "India", sabah: "Bumiputera Sabah", sarawak: "Bumiputera Sarawak", others: "Lain-lain" },
    maritalStatusOptions: { married: "Berkahwin", single: "Bujang", divorced_widowed: "Bercerai / Duda / Janda" },
    educationOptions: { none: "Tiada Pendidikan Formal", primary: "Sekolah Rendah", secondary: "Sekolah Menengah", tertiary: "Sijil, Diploma, Ijazah dan ke atas" },
    occupationOptions: { gov: "Penjawat Awam", private: "Swasta", self: "Bekerja Sendiri", unemployed: "Tidak Bekerja", student: "Pelajar", retired: "Pesara", housewife: "Suri Rumah", others: "Lain-lain" },
    contextTitle: "Bahagian B: Konteks Rawatan",
    treatmentLocationLabel: "Kategori Rawatan (nyatakan wad / klinik jika berkenaan)",
    treatmentLocationOptions: { inpatient: "Pesakit Dalam", outpatient: "Pesakit Luar" },
    detailPlaceholder: "cth. Wad 5C / Klinik Perubatan",
    serviceLocationLabel: "Jabatan Utama Perkhidmatan Yang Dinilai",
    mypsqTitle: "Bahagian C: Penilaian Perkhidmatan Kami (MyPSQ)",
    scale: ["Sangat Tidak Setuju", "Tidak Setuju", "Neutral", "Setuju", "Sangat Setuju"],
    questions: [
      "1. Saya berpuas hati dengan kualiti perkhidmatan perubatan yang diterima.",
      "2. Saya berpuas hati dengan kecekapan petugas kesihatan dan ketelitian pemeriksaan yang diberikan.",
      "3. Saya berpuas hati dengan layanan petugas kesihatan (sikap hormat, prihatin dan tanpa diskriminasi).",
      "4. Saya berpuas hati dengan penjelasan petugas kesihatan dan kesediaan mereka mendengar kata-kata saya.",
      "5. Saya berpuas hati dengan kos rawatan dan merasakan ia adalah berpatutan.",
      "6. Saya berpuas hati dengan masa yang diluangkan oleh petugas kesihatan untuk merawat saya.",
      "7. Saya berpuas hati dengan temu janji, tempoh menunggu, dan akses kepada perkhidmatan kesihatan."
    ],
    commentsTitle: "Komen & Cadangan Mengenai Pengalaman Rawatan dan Perkhidmatan",
    commentsPlaceholder: "Kongsikan cadangan penambahbaikan anda...",
    appraisalTitle: "Pengalaman Positif atau Penghargaan",
    appraisalPlaceholder: "Kongsikan penghargaan anda kepada petugas...",
    facilitiesTitle: "Bahagian D: Penilaian Infrastruktur & Kemudahan",
    facilitiesQuestion: "Apakah tahap kepuasan anda terhadap infrastruktur yang disediakan (tempat letak kereta, kawasan menunggu, tandas, lobi)?",
    facilitiesScale: ["Sangat Tidak Berpuas Hati", "Tidak Berpuas Hati", "Neutral", "Berpuas Hati", "Sangat Berpuas Hati"],
    facilitiesTags: ["Tempat Letak Kereta", "Kawasan Menunggu", "Tandas", "Lobi", "Kafe/Kafeteria", "Papan Tanda", "Surau", "Wad", "Klinik", "Lif", "Lain-Lain"],
    facilitiesCommentLabel: "Pilih satu atau lebih infrastruktur berkaitan dan tulis komen anda di bawah:",
    facilitiesPlaceholder: "Ulasan tambahan mengenai kemudahan fasiliti...",
    modalTitle: "Ringkasan Maklum Balas",
    footer: "Kementerian Kesihatan Malaysia · Portal Maklum Balas Awam MyQ-Core (PSQ-18)"
  },
  zh: {
    title: "马来西亚病人满意度问卷 (MyPSQ)",
    subtitle: "马来西亚卫生部 · 公共医疗服务体验反馈",
    langLabel: "语言:",
    printBtn: "打印",
    resetBtn: "重置",
    submitBtn: "提交反馈",
    sendingBtn: "提交中...",
    waitBtn: "请稍候 {s} 秒...",
    closeBtn: "关闭",
    statePlaceholder: "— 选择州属 —",
    hospitalPlaceholder: "— 选择医院 / 医疗机构 —",
    servicePlaceholder: "— 选择部门 / 服务 —",
    selectStateErr: "请选择州属。",
    selectHospitalErr: "请选择医院 / 医疗机构。",
    selectServiceErr: "请选择部门 / 服务。",
    captchaErr: "安全验证答案不正确，请重试。",
    submitSuccessMsg: "感谢您！您的反馈已成功提交，表格已重置。",
    submitErrorMsg: "抱歉，提交表格时发生错误，请重试。",
    quotaLabel: "提交次数:",
    quotaBlocked: "此地点的提交配额已满（501次或以上）。",
    notAnswered: "未作答",
    notProvided: "未填写",
    noneText: "无",
    scoreLabel: "评分",
    commentLabel: "评论",
    taggedInfraLabel: "已选基础设施",
    captchaLabel: "防机器人验证 — 请输入结果",
    introHtml: "<ul><li>本表格中的所有问题均围绕您近期接受医疗服务的体验而设。</li><li>若由家属、代表或监护人代为填写，请依据患者本人的体验作答。</li></ul>",
    demographicsTitle: "A部分：个人资料",
    stateLabel: "州属",
    hospitalLabel: "医院 / 医疗机构",
    genderLabel: "性别",
    ageLabel: "年龄组",
    ethnicityLabel: "种族",
    maritalStatusLabel: "婚姻状况",
    educationLabel: "最高教育水平",
    occupationLabel: "职业状况",
    genderOptions: { male: "男性", female: "女性" },
    ageOptions: { a: "≤ 17岁", b: "18 - 30岁", c: "31 - 40岁", d: "41 - 50岁", e: "51 - 60岁", f: "≥ 61岁" },
    ethnicityOptions: { malay: "马来人", chinese: "华人", indian: "印度人", sabah: "沙巴土著", sarawak: "砂拉越土著", others: "其他" },
    maritalStatusOptions: { married: "已婚", single: "单身", divorced_widowed: "离婚 / 丧偶" },
    educationOptions: { none: "无正规教育", primary: "小学", secondary: "中学", tertiary: "证书、文凭、学位及以上" },
    occupationOptions: { gov: "政府雇员", private: "私人界雇员", self: "自雇人士", unemployed: "无业", student: "学生", retired: "退休人士", housewife: "家庭主妇", others: "其他" },
    contextTitle: "B部分：治疗背景",
    treatmentLocationLabel: "接受治疗类别（可注明病房或诊所）",
    treatmentLocationOptions: { inpatient: "住院病人", outpatient: "门诊病人" },
    detailPlaceholder: "例如：5C病房 / 专科诊所",
    serviceLocationLabel: "所评估服务的主要部门",
    mypsqTitle: "C部分：服务质量评价 (MyPSQ)",
    scale: ["非常不同意", "不同意", "中立", "同意", "非常同意"],
    questions: [
      "1. 我对所接受的医疗服务质量感到满意。",
      "2. 我对医护人员的能力与所提供的仔细检查感到满意。",
      "3. 我对医护人员的服务态度（尊重、关心和无歧视）感到满意。",
      "4. 我对医护人员的解释以及他们愿意聆听我的意见感到满意。",
      "5. 我对治疗费用感到满意，并认为它是合理的。",
      "6. 我对医护人员为我治疗所花费的时间感到满意。",
      "7. 我对预约、等待时间以及获得医疗服务的便利性感到满意。"
    ],
    commentsTitle: "关于治疗体验与服务的评论与建议",
    commentsPlaceholder: "请分享您的改进建议...",
    appraisalTitle: "正面体验或赞赏",
    appraisalPlaceholder: "分享您对医护人员的赞赏...",
    facilitiesTitle: "D部分：基础设施评估",
    facilitiesQuestion: "您对所提供的基础设施满意度如何？（例如：停车场、等候区、厕所、大厅）",
    facilitiesScale: ["非常不满意", "不满意", "中立", "满意", "非常满意"],
    facilitiesTags: ["停车场", "等候区", "厕所", "大堂", "咖啡厅/食堂", "指示牌", "祈祷室", "病房", "诊所", "电梯", "其他"],
    facilitiesCommentLabel: "请选择一个或多个相关基础设施，并在下方填写意见：",
    facilitiesPlaceholder: "关于设施基础设施的意见...",
    modalTitle: "反馈摘要",
    footer: "马来西亚卫生部 · MyQ-Core 公共反馈平台 (PSQ-18)"
  },
  ta: {
    title: "மலேசியா நோயாளி திருப்தி வினாத்தாள் (MyPSQ)",
    subtitle: "மலேசிய சுகாதார அமைச்சு · பொது நோயாளி அனுபவ கருத்து",
    langLabel: "மொழி:",
    printBtn: "அச்சிடு",
    resetBtn: "மீட்டமை",
    submitBtn: "சமர்ப்பிக்கவும்",
    sendingBtn: "சமர்ப்பிக்கிறது...",
    waitBtn: "{s} வினாடிகள் காத்திருக்கவும்...",
    closeBtn: "மூடு",
    statePlaceholder: "— மாநிலத்தைத் தேர்ந்தெடுக்கவும் —",
    hospitalPlaceholder: "— மருத்துவமனையைத் தேர்ந்தெடுக்கவும் —",
    servicePlaceholder: "— துறையைத் தேர்ந்தெடுக்கவும் —",
    selectStateErr: "தயவுசெய்து மாநிலத்தைத் தேர்ந்தெடுக்கவும்.",
    selectHospitalErr: "தயவுசெய்து மருத்துவமனையைத் தேர்ந்தெடுக்கவும்.",
    selectServiceErr: "தயவுசெய்து துறையைத் தேர்ந்தெடுக்கவும்.",
    captchaErr: "பாதுகாப்பு சரிபார்ப்பு பதில் தவறானது.",
    submitSuccessMsg: "நன்றி! உங்கள் கருத்து வெற்றிகரமாக சமர்ப்பிக்கப்பட்டது.",
    submitErrorMsg: "படிவத்தை சமர்ப்பிப்பதில் பிழை ஏற்பட்டது. மீண்டும் முயற்சிக்கவும்.",
    quotaLabel: "சமர்ப்பிப்புகள்:",
    quotaBlocked: "இந்த இடத்திற்கான ஒதுக்கீடு (501+) எட்டப்பட்டுள்ளது.",
    notAnswered: "பதிலளிக்கப்படவில்லை",
    notProvided: "குறிப்பிடப்படவில்லை",
    noneText: "ஏதுமில்லை",
    scoreLabel: "மதிப்பெண்",
    commentLabel: "கருத்து",
    taggedInfraLabel: "தேர்ந்தெடுக்கப்பட்ட உள்கட்டமைப்பு",
    captchaLabel: "பாதுகாப்பு சரிபார்ப்பு — விடை என்ன",
    introHtml: "<ul><li>இந்த படிவத்தில் உள்ள அனைத்து கேள்விகளும் உங்களின் சமீபத்திய சுகாதார சேவை அனுபவத்தைக் குறிக்கின்றன.</li><li>உறவினர் அல்லது பாதுகாவலர் பூர்த்தி செய்தால், நோயாளியின் அனுபவத்தின் அடிப்படையில் பதிலளிக்கவும்.</li></ul>",
    demographicsTitle: "பிரிவு A: மக்கள்தொகை தகவல்",
    stateLabel: "மாநிலம்",
    hospitalLabel: "மருத்துவமனை / நிலையம்",
    genderLabel: "பாலினம்",
    ageLabel: "வயது பிரிவு",
    ethnicityLabel: "இனம்",
    maritalStatusLabel: "திருமண நிலை",
    educationLabel: "உயர்நிலை கல்வி",
    occupationLabel: "தொழில் நிலை",
    genderOptions: { male: "ஆண்", female: "பெண்" },
    ageOptions: { a: "≤ 17 வயது", b: "18 - 30 வயது", c: "31 - 40 வயது", d: "41 - 50 வயது", e: "51 - 60 வயது", f: "≥ 61 வயது" },
    ethnicityOptions: { malay: "மலாய்", chinese: "சீனர்", indian: "இந்தியர்", sabah: "சபா பூமிபுத்ரா", sarawak: "சரவாக் பூமிபுத்ரா", others: "மற்றவை" },
    maritalStatusOptions: { married: "திருமணமானவர்", single: "திருமணமாகாதவர்", divorced_widowed: "விவாகரத்தானவர் / விதவை" },
    educationOptions: { none: "முறைசாரா கல்வி இல்லை", primary: "தொடக்கப் பள்ளி", secondary: "இடைநிலைப் பள்ளி", tertiary: "சான்றிதழ், டிப்லோமா, பட்டதாரி & மேல்" },
    occupationOptions: { gov: "அரசு ஊழியர்", private: "தனியார் ஊழியர்", self: "சுய தொழில்", unemployed: "வேலையில்லாதவர்", student: "மாணவர்", retired: "ஓய்வு பெற்றவர்", housewife: "இல்லத்தரசி", others: "மற்றவை" },
    contextTitle: "பிரிவு B: சிகிச்சை சூழல்",
    treatmentLocationLabel: "சிகிச்சை வகை (வார்டு / கிளினிக் குறிப்பிடவும்)",
    treatmentLocationOptions: { inpatient: "உள்நோயாளி", outpatient: "வெளிநோயாளி" },
    detailPlaceholder: "எ.கா. வார்டு 5C",
    serviceLocationLabel: "மதிப்பீடு செய்யப்படும் முதன்மைத் துறை",
    mypsqTitle: "பிரிவு C: சேவை மதிப்பீடு (MyPSQ)",
    scale: ["முற்றிலும் ஏற்கவில்லை", "ஏற்கவில்லை", "நடுநிலை", "ஏற்கிறேன்", "முற்றிலும் ஏற்கிறேன்"],
    questions: [
      "1. பெறப்பட்ட மருத்துவ சேவையின் தரத்தில் நான் திருப்தி அடைகிறேன்.",
      "2. சுகாதாரப் பணியாளர்களின் திறமை மற்றும் பரிசோதனையின் துல்லியத்தில் நான் திருப்தி அடைகிறேன்.",
      "3. சுகாதாரப் பணியாளர்களின் கவனிப்பில் (மரியாதை, அக்கறை மற்றும் பாகுபாடின்மை) நான் திருப்தி அடைகிறேன்.",
      "4. சுகாதாரப் பணியாளர்களின் விளக்கம் அளித்தல் மற்றும் என் வார்த்தைகளைக் கேட்க தயாராக இருப்பதிலும் நான் திருப்தி அடைகிறேன்.",
      "5. சிகிச்சையின் செலவு நியாயமானதென்று நான் திருப்தி அடைகிறேன்.",
      "6. எனக்கு சிகிச்சை அளிக்க சுகாதாரப் பணியாளர்கள் செலவிடும் நேரத்தில் நான் திருப்தி அடைகிறேன்.",
      "7. சந்திப்பு, காத்திருக்கும் நேரம் மற்றும் சுகாதார சேவைகளுக்கான அணுகலில் நான் திருப்தி அடைகிறேன்."
    ],
    commentsTitle: "சிகிச்சை மற்றும் சேவை அனுபவம் குறித்த கருத்துகள்",
    commentsPlaceholder: "உங்கள் பரிந்துரைகளைப் பகிரவும்...",
    appraisalTitle: "நேர்மறையான அனுபவம் அல்லது பாராட்டுகள்",
    appraisalPlaceholder: "உங்கள் பாராட்டுகளைப் பகிரவும்...",
    facilitiesTitle: "பிரிவு D: உள்கட்டமைப்பு மதிப்பீடு",
    facilitiesQuestion: "வழங்கப்பட்ட கட்டமைப்பில் உங்கள் திருப்தி நிலை என்ன (வாகனம் நிறுத்துமிடம், காத்திருக்கும் இடம், கழிப்பறை, லாபி)?",
    facilitiesScale: ["முற்றிலும் அதிருப்தி", "அதிருப்தி", "நடுநிலை", "திருப்தி", "முற்றிலும் திருப்தி"],
    facilitiesTags: ["வாகனம் நிறுத்துமிடம்", "காத்திருக்கும் இடம்", "கழிப்பறை", "லாபி", "சிற்றுண்டிச்சாலை", "அறிவிப்பு பலகை", "பிரார்த்தனை அறை", "வார்டு", "மருத்துவமனை", "மின்தூக்கி", "மற்றவை"],
    facilitiesCommentLabel: "தொடர்புடைய உள்கட்டமைப்புகளைத் தேர்ந்தெடுத்து கீழே கருத்து எழுதவும்:",
    facilitiesPlaceholder: "உள்கட்டமைப்பு குறித்த கருத்து...",
    modalTitle: "பதில் சுருக்கம்",
    footer: "மலேசிய சுகாதார அமைச்சு · MyQ-Core (PSQ-18)"
  },
  iban: {
    title: "Malaysia Patient Satisfaction Questionnaire (MyPSQ)",
    subtitle: "Kementerian Kesihatan Malaysia · Timbal Peneleba Pesakit",
    langLabel: "Jaku:",
    printBtn: "Chetak",
    resetBtn: "Bungkar Baru",
    submitBtn: "Anjung Saut",
    sendingBtn: "Nganjung...",
    waitBtn: "Nganti {s} saat...",
    closeBtn: "Tutup",
    statePlaceholder: "— Pilih Nengeri —",
    hospitalPlaceholder: "— Pilih Sepital / Fasiliti —",
    servicePlaceholder: "— Pilih Endur Servis —",
    selectStateErr: "Sila pilih Nengeri.",
    selectHospitalErr: "Sila pilih Sepital / Fasiliti.",
    selectServiceErr: "Sila pilih Endur Servis.",
    captchaErr: "Saut pengesahan salah. Sila uji baru.",
    submitSuccessMsg: "Terima kasih! Saut nuan udah mujur dianjung.",
    submitErrorMsg: "Bisi penyalah maya nganjung pom. Sila uji baru.",
    quotaLabel: "Penyampau Saut:",
    quotaBlocked: "Kuota penghantaran lokasi tu udah penuh (501+).",
    notAnswered: "Nadai disaut",
    notProvided: "Nadai dipadah",
    noneText: "Nadai",
    scoreLabel: "Skor",
    commentLabel: "Komen",
    taggedInfraLabel: "Infrastruktur Dipilih",
    captchaLabel: "Pengesahan Anti-Bot — Nama asil",
    introHtml: "<ul><li>Semua tanya dalam pom tu bekaul enggau peneleba nuan ba pengawa ngintu pengerai ti pemadu baru.</li><li>Enti pom tu diisi kaban belayan/pengari/penyaga pesakit, penerang nya patut nuju ngagai peneleba pesakit.</li></ul>",
    demographicsTitle: "Genteran A: Penerang Demografi",
    stateLabel: "Nengeri",
    hospitalLabel: "Sepital / Fasiliti",
    genderLabel: "Jantina",
    ageLabel: "Raban Umur",
    ethnicityLabel: "Bansa",
    maritalStatusLabel: "Status Tikah",
    educationLabel: "Tikal Pelajar Pemadu Tinggi",
    occupationLabel: "Status Pengawa",
    genderOptions: { male: "Laki", female: "Indu" },
    ageOptions: { a: "≤ 17 taun", b: "18 - 30 taun", c: "31 - 40 taun", d: "41 - 50 taun", e: "51 - 60 taun", f: "≥ 61 taun" },
    ethnicityOptions: { malay: "Melayu", chinese: "Cina", indian: "India", sabah: "Bumiputera Sabah", sarawak: "Bumiputera Sarawak", others: "Bansa Bukai" },
    maritalStatusOptions: { married: "Udah Nikah", single: "Bedau Nikah", divorced_widowed: "Sarak / Balu" },
    educationOptions: { none: "Nadai Pelajar Formal", primary: "Sekula Primari", secondary: "Sekula Sekondari", tertiary: "Sijil, Diploma, Ijazah & ke atas" },
    occupationOptions: { gov: "Gawa Perintah", private: "Gawa Swasta", self: "Gawa Kediri", unemployed: "Nadai Gawa", student: "Pelajar", retired: "Pensin", housewife: "Indu Rumah", others: "Bukai" },
    contextTitle: "Genteran B: Konteks Perubat",
    treatmentLocationLabel: "Kategori Perubat (padahka wad / klinik)",
    treatmentLocationOptions: { inpatient: "Pesakit Dalam", outpatient: "Pesakit Luar" },
    detailPlaceholder: "cth. Wad 5C",
    serviceLocationLabel: "Endur Servis Ti Dipechara",
    mypsqTitle: "Genteran C: Penemu Bekaul Enggau Servis Kami (MyPSQ)",
    scale: ["Amat Enda Setuju", "Enda Setuju", "Neutral", "Setuju", "Amat Setuju"],
    questions: [
      "1. Aku gaga ati enggau kualiti servis perubat ti diterima.",
      "2. Aku gaga ati enggau penyikar pengereja pengawa pengerai sereta penyilik peresa ti diberi.",
      "3. Aku gaga ati enggau chara berubat ti disediaka pengereja pengawa pengerai (bebasa, siru sereta nadai bechiping).",
      "4. Aku gaga ati enggau penerang pengereja pengawa pengerai sereta pengeran sida ninga ke jaku aku.",
      "5. Aku gaga ati enggau ungkus berubat sereta ngasaika iya patut.",
      "6. Aku gaga ati enggau timpuh ti dikena pengereja pengawa pengerai ngubat aku.",
      "7. Aku gaga ati enggau temu janji, jam nganti, sereta akses ngagai servis pengerai."
    ],
    commentsTitle: "Komen & Lalau Bekaul Enggau Peneleba Perubat",
    commentsPlaceholder: "Tulis komen enggau lalau nuan ditu...",
    appraisalTitle: "Peneleba Manah tauka Terima Kasih",
    appraisalPlaceholder: "Kunsika tanda terima kasih nuan...",
    facilitiesTitle: "Genteran D: Nilai Infrastruktur",
    facilitiesQuestion: "Nama tikas pemuas ati nuan senentang infrastruktur ti disediaka (palan parking, endur nganti, agu, lobi)?",
    facilitiesScale: ["Amat Enda Puas Ati", "Enda Puas Ati", "Neutral", "Puas Ati", "Amat Puas Ati"],
    facilitiesTags: ["Palan Parking", "Endur Nganti", "Agu", "Lobi", "Kopitiam/Palan Makai", "Papan Tanda", "Surau", "Wad", "Klinik", "Lif", "Bukai"],
    facilitiesCommentLabel: "Pilih siti tauka lebih infrastruktur ti bekaul, udah nya tulis komen ba baruh tu:",
    facilitiesPlaceholder: "Komen pasal infrastruktur...",
    modalTitle: "Ringkas Saut",
    footer: "Kementerian Kesihatan Malaysia · MyQ-Core (PSQ-18)"
  }
};

const pub = {
  facilities: [],
  publicForms: [],
  activeMode: "MYPSQ",
  activeFormDef: null,
  lang: "en",
  params: new URLSearchParams(window.location.search),
  lockedFields: { state: false, hospital: false, service: false, treatment: false, treatmentText: false },
  currentQuotaCount: null,
  isCooldown: false,
  mypsqCaptcha: { question: "", answer: 0 },
  customCaptcha: { question: "", answer: 0 },
  customSigPads: {}
};

function getEl(id) {
  return document.getElementById(id);
}

function getLang(lang = pub.lang) {
  return TRANSLATIONS[lang] || TRANSLATIONS.en;
}

function normalizeStateParam(raw) {
  if (!raw) return "";
  const trimmed = raw.trim();
  const alias = STATE_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias;
  const exact = STATES.find((s) => s.toLowerCase() === trimmed.toLowerCase());
  return exact || trimmed;
}

function findFacilityMatch(nameOrId, stateHint = "") {
  const q = String(nameOrId || "").trim().toLowerCase();
  if (!q) return null;
  const byId = pub.facilities.find((f) => f.id.toLowerCase() === q);
  if (byId) return byId;
  const byName = pub.facilities.find((f) => f.name.toLowerCase() === q);
  if (byName) return byName;
  const byPartial = pub.facilities.find((f) =>
    (!stateHint || f.state === stateHint) &&
    (f.name.toLowerCase().includes(q) || q.includes(f.name.toLowerCase()))
  );
  if (byPartial) return byPartial;
  return pub.facilities.find((f) => f.name.toLowerCase().includes(q) || q.includes(f.name.toLowerCase())) || null;
}

function checkInAppWebView() {
  const ua = navigator.userAgent || navigator.vendor || "";
  const inApp = ["FBAN", "FBAV", "Instagram", "Line", "WeChat", "MicroMessenger"].some((tok) => ua.includes(tok));
  getEl("pub-webview-warn")?.classList.toggle("hidden", !inApp);
}

function resetMypsqCaptcha() {
  pub.mypsqCaptcha = generateMathChallenge();
  const qEl = getEl("mypsq-captcha-q");
  if (qEl) qEl.textContent = pub.mypsqCaptcha.question;
  const aEl = getEl("mypsq-captcha-a");
  if (aEl) aEl.value = "";
}

function resetCustomCaptcha() {
  pub.customCaptcha = generateMathChallenge();
  const qEl = getEl("pf-captcha-q");
  if (qEl) qEl.textContent = pub.customCaptcha.question;
  const aEl = getEl("pf-captcha-a");
  if (aEl) aEl.value = "";
}

function populateMypsqStates(selectedState = "") {
  const t = getLang();
  const sel = getEl("mypsq-state");
  const cur = selectedState || sel.value;
  sel.innerHTML = `<option value="">${esc(t.statePlaceholder)}</option>` +
    STATES.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (cur && STATES.includes(cur)) sel.value = cur;
}

function populateMypsqHospitals(stateVal, selectedFacName = "") {
  const t = getLang();
  const sel = getEl("mypsq-hospital");
  const cur = selectedFacName || sel.value;
  const list = stateVal
    ? pub.facilities.filter((f) => f.state === stateVal && f.active !== false)
    : [];
  sel.innerHTML = `<option value="">${esc(t.hospitalPlaceholder)}</option>` +
    list.map((f) => `<option value="${esc(f.name)}" data-fac-id="${esc(f.id)}">${esc(f.name)}</option>`).join("");
  if (cur && list.some((f) => f.name === cur)) sel.value = cur;
}

function populateMypsqServices(selectedService = "") {
  const t = getLang();
  const sel = getEl("mypsq-service");
  const cur = selectedService || sel.value;
  sel.innerHTML = `<option value="">${esc(t.servicePlaceholder)}</option>` +
    CLINICAL_SERVICES.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (cur && CLINICAL_SERVICES.includes(cur)) sel.value = cur;
}

async function refreshMypsqQuota() {
  const badge = getEl("mypsq-quota-badge");
  const t = getLang();
  const hospName = getEl("mypsq-hospital").value;
  const treat = document.querySelector('#mypsq-form input[name="mypsq_treat"]:checked')?.value || "";

  if (!hospName || !treat) {
    pub.currentQuotaCount = null;
    if (badge) badge.textContent = `${t.quotaLabel} —`;
    return;
  }

  const counter = await getPublicCounter(hospName);
  const cnt = treat === "inpatient" ? (counter.inpatientCount || 0) : (counter.outpatientCount || 0);
  pub.currentQuotaCount = cnt;
  if (badge) {
    badge.textContent = `${t.quotaLabel} ${cnt} / ${APP_CONFIG.mypsqQuotaLimit}`;
    badge.className = cnt > APP_CONFIG.mypsqQuotaLimit ? "tag tag-crimson" : "tag tag-accent";
  }
}

function renderMypsqUi() {
  const t = getLang();
  const form = getEl("mypsq-form");

  const savedRadios = {};
  ["mypsq_gender", "mypsq_age", "mypsq_eth", "mypsq_mar", "mypsq_edu", "mypsq_occ", "mypsq_treat", "mypsq_fac_score", "q1", "q2", "q3", "q4", "q5", "q6", "q7"].forEach((name) => {
    const chk = form.querySelector(`input[name="${name}"]:checked`);
    if (chk) savedRadios[name] = chk.value;
  });
  const savedInText = getEl("mypsq-inpatient-text")?.value || "";
  const savedOutText = getEl("mypsq-outpatient-text")?.value || "";
  const savedTags = Array.from(document.querySelectorAll("#mypsq-fac-tags .infra-tag"))
    .map((btn, idx) => (btn.classList.contains("selected") ? idx : -1))
    .filter((i) => i >= 0);

  const curState = getEl("mypsq-state").value;
  const curHosp = getEl("mypsq-hospital").value;
  const curServ = getEl("mypsq-service").value;

  getEl("pub-hero-title").textContent = t.title;
  getEl("pub-hero-sub").textContent = t.subtitle;
  getEl("pub-print-btn").textContent = t.printBtn;
  getEl("pub-reset-btn").textContent = t.resetBtn;
  if (!pub.isCooldown) getEl("mypsq-submit-btn").textContent = t.submitBtn;
  getEl("mypsq-intro").innerHTML = t.introHtml;

  getEl("mypsq-sec-a-title").textContent = t.demographicsTitle;
  getEl("mypsq-state-lbl").textContent = t.stateLabel;
  getEl("mypsq-hosp-lbl").textContent = t.hospitalLabel;
  getEl("mypsq-gender-lbl").textContent = t.genderLabel;
  getEl("mypsq-age-lbl").textContent = t.ageLabel;
  getEl("mypsq-eth-lbl").textContent = t.ethnicityLabel;
  getEl("mypsq-mar-lbl").textContent = t.maritalStatusLabel;
  getEl("mypsq-edu-lbl").textContent = t.educationLabel;
  getEl("mypsq-occ-lbl").textContent = t.occupationLabel;

  getEl("mypsq-sec-b-title").textContent = t.contextTitle;
  getEl("mypsq-treat-lbl").textContent = t.treatmentLocationLabel;
  getEl("mypsq-service-lbl").textContent = t.serviceLocationLabel;

  getEl("mypsq-sec-c-title").textContent = t.mypsqTitle;
  getEl("mypsq-comments-title").textContent = t.commentsTitle;
  getEl("mypsq-comments").placeholder = t.commentsPlaceholder;
  getEl("mypsq-appraisal-title").textContent = t.appraisalTitle;
  getEl("mypsq-appraisal").placeholder = t.appraisalPlaceholder;

  getEl("mypsq-sec-d-title").textContent = t.facilitiesTitle;
  getEl("mypsq-fac-q-text").textContent = t.facilitiesQuestion;
  getEl("mypsq-fac-tags-lbl").textContent = t.facilitiesCommentLabel;
  getEl("mypsq-fac-comment").placeholder = t.facilitiesPlaceholder;
  getEl("mypsq-captcha-lbl").textContent = t.captchaLabel;
  getEl("mypsq-footer").textContent = t.footer;

  populateMypsqStates(curState);
  populateMypsqHospitals(getEl("mypsq-state").value, curHosp);
  populateMypsqServices(curServ);

  const renderRadioGrid = (containerId, name, opts) => {
    const box = getEl(containerId);
    box.innerHTML = Object.entries(opts).map(([k, lbl], idx) => `
      <label class="radio-opt card-sub" style="padding:0.5rem 0.7rem;">
        <input type="radio" name="${name}" value="${esc(k)}" ${idx === 0 ? "required" : ""} ${savedRadios[name] === k ? "checked" : ""}>
        <span>${esc(lbl)}</span>
      </label>`).join("");
  };

  renderRadioGrid("mypsq-gender-opts", "mypsq_gender", t.genderOptions);
  renderRadioGrid("mypsq-age-opts", "mypsq_age", t.ageOptions);
  renderRadioGrid("mypsq-eth-opts", "mypsq_eth", t.ethnicityOptions);
  renderRadioGrid("mypsq-mar-opts", "mypsq_mar", t.maritalStatusOptions);
  renderRadioGrid("mypsq-edu-opts", "mypsq_edu", t.educationOptions);
  renderRadioGrid("mypsq-occ-opts", "mypsq_occ", t.occupationOptions);

  const treatWrap = getEl("mypsq-treat-opts");
  treatWrap.innerHTML = Object.entries(t.treatmentLocationOptions).map(([k, lbl], idx) => {
    const isChk = savedRadios.mypsq_treat === k;
    const textVal = k === "inpatient" ? savedInText : savedOutText;
    return `
      <div class="form-grid cols-2" style="gap:0.55rem;align-items:center;">
        <label class="radio-opt card-sub" style="padding:0.55rem 0.75rem;">
          <input type="radio" name="mypsq_treat" value="${esc(k)}" ${idx === 0 ? "required" : ""} ${isChk ? "checked" : ""}>
          <span style="font-weight:700;">${esc(lbl)}</span>
        </label>
        <input type="text" id="mypsq-${k}-text" class="inp" value="${esc(textVal)}" placeholder="${esc(t.detailPlaceholder)}" ${isChk ? "" : "disabled"}>
      </div>`;
  }).join("");

  treatWrap.querySelectorAll('input[name="mypsq_treat"]').forEach((r) => {
    r.addEventListener("change", () => {
      if (pub.lockedFields.treatment) return;
      ["inpatient", "outpatient"].forEach((k) => {
        const inp = getEl(`mypsq-${k}-text`);
        if (inp) {
          inp.disabled = r.value !== k;
          if (r.value !== k) inp.value = "";
        }
      });
      refreshMypsqQuota();
    });
  });

  const qWrap = getEl("mypsq-questions-wrap");
  qWrap.innerHTML = t.questions.map((qText, i) => {
    const qName = `q${i + 1}`;
    return `
      <div class="card-sub" style="padding:0.9rem;">
        <div style="font-weight:700;font-size:0.9rem;">${esc(qText)} <span style="color:var(--crimson);">*</span></div>
        <div class="likert-5">
          ${t.scale.map((sLbl, sIdx) => {
            const v = String(sIdx + 1);
            return `
              <label class="likert-card">
                <span class="likert-emoji">${EMOJIS[sIdx]}</span>
                <input type="radio" name="${qName}" value="${v}" ${sIdx === 0 ? "required" : ""} ${savedRadios[qName] === v ? "checked" : ""}>
                <span class="likert-text">${esc(sLbl)}</span>
              </label>`;
          }).join("")}
        </div>
      </div>`;
  }).join("");

  const facScale = getEl("mypsq-fac-scale");
  facScale.innerHTML = t.facilitiesScale.map((sLbl, sIdx) => {
    const v = String(sIdx + 1);
    return `
      <label class="likert-card">
        <span class="likert-emoji">${EMOJIS[sIdx]}</span>
        <input type="radio" name="mypsq_fac_score" value="${v}" ${sIdx === 0 ? "required" : ""} ${savedRadios.mypsq_fac_score === v ? "checked" : ""}>
        <span class="likert-text">${esc(sLbl)}</span>
      </label>`;
  }).join("");

  const tagsBox = getEl("mypsq-fac-tags");
  tagsBox.innerHTML = t.facilitiesTags.map((lbl, idx) => `
    <button type="button" class="infra-tag ${savedTags.includes(idx) ? "selected" : ""}" data-tag-idx="${idx}">${esc(lbl)}</button>
  `).join("");
  tagsBox.querySelectorAll(".infra-tag").forEach((b) => {
    b.addEventListener("click", () => b.classList.toggle("selected"));
  });

  applyMypsqUrlPrefillAndLocks();
  refreshMypsqQuota();
}

function applyMypsqUrlPrefillAndLocks() {
  const stParam = normalizeStateParam(pub.params.get("state") || "");
  const hospParam = pub.params.get("hospital") || "";
  const servParam = pub.params.get("service") || "";
  const treatParam = (pub.params.get("treatment") || "").toLowerCase();
  const treatTextParam = pub.params.get("treatmentText") || "";

  if (stParam && STATES.includes(stParam)) {
    const stSel = getEl("mypsq-state");
    stSel.value = stParam;
    stSel.disabled = true;
    pub.lockedFields.state = true;
    populateMypsqHospitals(stParam);
  }

  if (hospParam) {
    const match = findFacilityMatch(hospParam, getEl("mypsq-state").value);
    if (match) {
      if (!getEl("mypsq-state").value) {
        getEl("mypsq-state").value = match.state;
        populateMypsqHospitals(match.state);
      }
      const hSel = getEl("mypsq-hospital");
      hSel.value = match.name;
      hSel.disabled = true;
      pub.lockedFields.hospital = true;
    }
  }

  if (servParam && CLINICAL_SERVICES.includes(servParam)) {
    const sSel = getEl("mypsq-service");
    sSel.value = servParam;
    sSel.disabled = true;
    pub.lockedFields.service = true;
  }

  if (treatParam === "inpatient" || treatParam === "outpatient") {
    const targetRadio = document.querySelector(`#mypsq-form input[name="mypsq_treat"][value="${treatParam}"]`);
    if (targetRadio) {
      targetRadio.checked = true;
      pub.lockedFields.treatment = true;
      document.querySelectorAll('#mypsq-form input[name="mypsq_treat"]').forEach((r) => { r.disabled = true; });
      ["inpatient", "outpatient"].forEach((k) => {
        const inp = getEl(`mypsq-${k}-text`);
        if (inp) inp.disabled = k !== treatParam;
      });
      const activeInp = getEl(`mypsq-${treatParam}-text`);
      if (activeInp && treatTextParam) {
        activeInp.value = treatTextParam;
        activeInp.readOnly = true;
        pub.lockedFields.treatmentText = true;
      }
    }
  }
}

function buildMypsqReceiptSummary() {
  const t = getLang();
  const form = getEl("mypsq-form");
  const getRad = (name, dict) => {
    const v = form.querySelector(`input[name="${name}"]:checked`)?.value;
    return v ? dict[v] : t.notAnswered;
  };
  const treat = form.querySelector('input[name="mypsq_treat"]:checked')?.value || "";
  const detail = treat ? (getEl(`mypsq-${treat}-text`)?.value.trim() || "") : "";
  const facScore = form.querySelector('input[name="mypsq_fac_score"]:checked')?.value;
  const tags = Array.from(document.querySelectorAll("#mypsq-fac-tags .infra-tag.selected")).map((b) => b.textContent);

  const lines = [
    `--- ${t.demographicsTitle} ---`,
    `${t.stateLabel}: ${getEl("mypsq-state").value || t.notProvided}`,
    `${t.hospitalLabel}: ${getEl("mypsq-hospital").value || t.notProvided}`,
    `${t.genderLabel}: ${getRad("mypsq_gender", t.genderOptions)}`,
    `${t.ageLabel}: ${getRad("mypsq_age", t.ageOptions)}`,
    `${t.ethnicityLabel}: ${getRad("mypsq_eth", t.ethnicityOptions)}`,
    `${t.maritalStatusLabel}: ${getRad("mypsq_mar", t.maritalStatusOptions)}`,
    `${t.educationLabel}: ${getRad("mypsq_edu", t.educationOptions)}`,
    `${t.occupationLabel}: ${getRad("mypsq_occ", t.occupationOptions)}`,
    "",
    `--- ${t.contextTitle} ---`,
    `${t.treatmentLocationLabel}: ${treat ? `${t.treatmentLocationOptions[treat]}${detail ? ` (${detail})` : ""}` : t.notAnswered}`,
    `${t.serviceLocationLabel}: ${getEl("mypsq-service").value || t.notProvided}`,
    "",
    `--- ${t.mypsqTitle} ---`
  ];
  for (let i = 1; i <= 7; i++) {
    const sc = form.querySelector(`input[name="q${i}"]:checked`)?.value;
    lines.push(`${t.questions[i - 1]}: ${sc ? t.scale[Number(sc) - 1] : t.notAnswered}`);
  }
  lines.push(
    "",
    `--- ${t.commentsTitle} ---`,
    getEl("mypsq-comments").value.trim() || t.noneText,
    "",
    `--- ${t.appraisalTitle} ---`,
    getEl("mypsq-appraisal").value.trim() || t.noneText,
    "",
    `--- ${t.facilitiesTitle} ---`,
    `${t.scoreLabel}: ${facScore ? t.facilitiesScale[Number(facScore) - 1] : t.notAnswered}`,
    `${t.taggedInfraLabel}: ${tags.join(", ") || t.noneText}`,
    `${t.commentLabel}: ${getEl("mypsq-fac-comment").value.trim() || t.noneText}`
  );
  return lines.join("\n");
}

function resetMypsqInputs() {
  const form = getEl("mypsq-form");
  form.reset();
  document.querySelectorAll("#mypsq-fac-tags .infra-tag.selected").forEach((b) => b.classList.remove("selected"));
  if (!pub.lockedFields.state) getEl("mypsq-state").value = "";
  if (!pub.lockedFields.hospital) {
    populateMypsqHospitals(getEl("mypsq-state").value);
    getEl("mypsq-hospital").value = "";
  }
  if (!pub.lockedFields.service) getEl("mypsq-service").value = "";
  if (!pub.lockedFields.treatment) {
    ["inpatient", "outpatient"].forEach((k) => {
      const inp = getEl(`mypsq-${k}-text`);
      if (inp) { inp.disabled = true; inp.value = ""; }
    });
  }
  applyMypsqUrlPrefillAndLocks();
  resetMypsqCaptcha();
  refreshMypsqQuota();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function handleMypsqSubmit(e) {
  e.preventDefault();
  if (pub.isCooldown) return;
  const t = getLang();
  const form = getEl("mypsq-form");

  const stVal = getEl("mypsq-state").value;
  const hospVal = getEl("mypsq-hospital").value;
  const servVal = getEl("mypsq-service").value;

  if (!stVal) return showToast(t.selectStateErr, "warn");
  if (!hospVal) return showToast(t.selectHospitalErr, "warn");
  if (!servVal) return showToast(t.selectServiceErr, "warn");

  const capAns = parseInt(getEl("mypsq-captcha-a").value, 10);
  if (capAns !== pub.mypsqCaptcha.answer) {
    resetMypsqCaptcha();
    return showToast(t.captchaErr, "err");
  }

  if (pub.currentQuotaCount !== null && pub.currentQuotaCount >= APP_CONFIG.mypsqQuotaLimit + 1) {
    return showToast(t.quotaBlocked, "err");
  }

  const ms = TRANSLATIONS.ms;
  const getRadKey = (name) => form.querySelector(`input[name="${name}"]:checked`)?.value || "";
  const treatKey = getRadKey("mypsq_treat");
  const facScore = getRadKey("mypsq_fac_score");
  const canonicalTags = Array.from(document.querySelectorAll("#mypsq-fac-tags .infra-tag.selected")).map((b) => {
    const idx = Number(b.dataset.tagIdx);
    return ms.facilitiesTags[idx] || b.textContent;
  });

  const facObj = findFacilityMatch(hospVal, stVal);
  const appraisal = sanitizeText(getEl("mypsq-appraisal").value, 1500);
  const payload = {
    negeri: stVal,
    hospital: hospVal,
    jantina: getRadKey("mypsq_gender") ? ms.genderOptions[getRadKey("mypsq_gender")] : "",
    umur: getRadKey("mypsq_age") ? ms.ageOptions[getRadKey("mypsq_age")] : "",
    bangsa: getRadKey("mypsq_eth") ? ms.ethnicityOptions[getRadKey("mypsq_eth")] : "",
    perkahwinan: getRadKey("mypsq_mar") ? ms.maritalStatusOptions[getRadKey("mypsq_mar")] : "",
    pendidikan: getRadKey("mypsq_edu") ? ms.educationOptions[getRadKey("mypsq_edu")] : "",
    pekerjaan: getRadKey("mypsq_occ") ? ms.occupationOptions[getRadKey("mypsq_occ")] : "",
    jenisPesakit: treatKey ? ms.treatmentLocationOptions[treatKey] : "",
    detailDalam: sanitizeText(getEl("mypsq-inpatient-text")?.value || "", 120),
    detailLuar: sanitizeText(getEl("mypsq-outpatient-text")?.value || "", 120),
    jabatan: servVal,
    skorFasiliti: facScore,
    tagFasiliti: canonicalTags.join(", "),
    komenFasiliti: sanitizeText(getEl("mypsq-fac-comment").value, 1500),
    q1: getRadKey("q1"),
    q2: getRadKey("q2"),
    q3: getRadKey("q3"),
    q4: getRadKey("q4"),
    q5: getRadKey("q5"),
    q6: getRadKey("q6"),
    q7: getRadKey("q7"),
    komen: sanitizeText(getEl("mypsq-comments").value, 2000),
    testimoni: appraisal ? `(${pub.lang.toUpperCase()}) - ${appraisal}` : ""
  };

  const receiptText = buildMypsqReceiptSummary();
  const btn = getEl("mypsq-submit-btn");
  pub.isCooldown = true;
  btn.disabled = true;
  btn.textContent = t.sendingBtn;

  try {
    await submitPublicResponse({
      formType: "MYPSQ",
      formId: "mypsq",
      formName: "Malaysia Patient Satisfaction Questionnaire (MyPSQ)",
      state: stVal,
      facilityId: facObj?.id || "",
      facilityName: hospVal,
      pkdId: facObj?.pkdId || "",
      treatmentType: treatKey,
      language: pub.lang,
      payload
    });

    getEl("pub-receipt-title").textContent = t.modalTitle;
    getEl("pub-receipt-banner").textContent = t.submitSuccessMsg;
    getEl("pub-receipt-summary").textContent = receiptText;
    getEl("pub-receipt-done").textContent = t.closeBtn;
    openModal("modal-pub-receipt");

    resetMypsqInputs();
    showToast(t.submitSuccessMsg, "ok");

    let secs = Math.floor(Math.random() * 6) + 8;
    btn.textContent = getLang().waitBtn.replace("{s}", String(secs));
    const timer = setInterval(() => {
      secs--;
      if (secs <= 0) {
        clearInterval(timer);
        pub.isCooldown = false;
        btn.disabled = false;
        btn.textContent = getLang().submitBtn;
      } else {
        btn.textContent = getLang().waitBtn.replace("{s}", String(secs));
      }
    }, 1000);
  } catch (err) {
    pub.isCooldown = false;
    btn.disabled = false;
    btn.textContent = t.submitBtn;
    showToast(err?.message || t.submitErrorMsg, "err");
  }
}

function populateCustomPublicLocations() {
  const stSel = getEl("pf-state");
  stSel.innerHTML = `<option value="">— Select State —</option>` +
    STATES.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");

  const filterFac = (stVal, prefName = "") => {
    const list = stVal ? pub.facilities.filter((f) => f.state === stVal && f.active !== false) : [];
    const fSel = getEl("pf-facility");
    fSel.innerHTML = `<option value="">— Select Facility —</option>` +
      list.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join("");
    if (prefName) {
      const m = findFacilityMatch(prefName, stVal);
      if (m) fSel.value = m.id;
    }
  };

  stSel.onchange = () => filterFac(stSel.value);

  const stParam = normalizeStateParam(pub.params.get("state") || "");
  const hospParam = pub.params.get("hospital") || "";
  if (stParam && STATES.includes(stParam)) {
    stSel.value = stParam;
    stSel.disabled = true;
    filterFac(stParam, hospParam);
  } else {
    stSel.disabled = false;
    filterFac("");
  }

  if (hospParam) {
    const match = findFacilityMatch(hospParam, stSel.value);
    if (match) {
      if (!stSel.value) {
        stSel.value = match.state;
        filterFac(match.state, match.name);
      }
      getEl("pf-facility").value = match.id;
      getEl("pf-facility").disabled = true;
    }
  } else {
    getEl("pf-facility").disabled = false;
  }
}

function renderCustomPublicForm(formDef) {
  pub.activeFormDef = formDef;
  pub.customSigPads = {};

  getEl("pub-hero-title").textContent = formDef.name;
  getEl("pub-hero-sub").textContent = `${formDef.program || "Ministry of Health Malaysia"} · Public Submission Portal`;
  getEl("pf-desc").textContent = formDef.description || "Please complete the required fields below and submit your response.";
  populateCustomPublicLocations();

  const wrapRoot = getEl("pf-fields-wrap");
  wrapRoot.innerHTML = "";

  (formDef.fields || []).forEach((f, idx) => {
    const wrap = document.createElement("div");
    wrap.dataset.pfWrap = f.key;
    if (f.condition?.fieldKey) {
      wrap.dataset.condKey = f.condition.fieldKey;
      wrap.dataset.condOp = f.condition.operator || "equals";
      wrap.dataset.condVal = f.condition.value ?? "";
    }

    if (f.type === "section") {
      wrap.innerHTML = `<div class="section-band" style="margin:0.25rem 0;"><h3>${esc(f.label)}</h3></div>`;
      wrapRoot.appendChild(wrap);
      return;
    }

    const reqCls = f.required ? "req" : "";
    const reqAttr = f.required ? "required" : "";
    const helpHtml = f.helpText ? `<div class="hint">${esc(f.helpText)}</div>` : "";

    if (f.type === "matrix") {
      const inpType = f.multiSelect ? "checkbox" : "radio";
      wrap.innerHTML = `
        <label class="lbl ${reqCls}">${esc(f.label)}</label>${helpHtml}
        <div class="matrix-wrap" style="margin-top:0.35rem;">
          <table class="matrix-tbl">
            <thead><tr><th>Statement</th>${(f.columns || []).map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>
              ${(f.rows || []).map((rLbl, rIdx) => `
                <tr>
                  <td>${esc(rLbl)}</td>
                  ${(f.columns || []).map((cLbl, cIdx) => {
                    const sc = Array.isArray(f.scores) && f.scores[cIdx] !== undefined ? f.scores[cIdx] : "";
                    return `<td><input type="${inpType}" class="pf-m-inp" name="pfm_${esc(f.key)}_${rIdx}" data-key="${esc(f.key)}" data-row="${esc(rLbl)}" data-score="${esc(sc)}" value="${esc(cLbl)}" ${f.required && !f.multiSelect && cIdx === 0 ? "required" : ""}></td>`;
                  }).join("")}
                </tr>`).join("")}
            </tbody>
          </table>
        </div>`;
      wrapRoot.appendChild(wrap);
      return;
    }

    if (f.type === "table") {
      const cols = f.columns || [];
      wrap.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.35rem;">
          <label class="lbl ${reqCls}" style="margin:0;">${esc(f.label)}</label>
          <button type="button" class="btn btn-xs pf-dt-add">+ Add Row</button>
        </div>${helpHtml}
        <div class="dyn-table-wrap">
          <table class="edit-tbl">
            <thead><tr>${cols.map((c) => `<th>${esc(c.label || c.key)}</th>`).join("")}<th style="width:2rem;"></th></tr></thead>
            <tbody class="pf-dt-body" data-key="${esc(f.key)}"></tbody>
            <tfoot class="dyn-table-foot hidden"></tfoot>
          </table>
        </div>`;
      const tb = wrap.querySelector(".pf-dt-body");
      const addRow = () => {
        const tr = document.createElement("tr");
        tr.innerHTML = cols.map((c, ci) => {
          const ck = c.key || `c${ci}`;
          if (c.type === "select") {
            const opts = Array.isArray(c.options) ? c.options : String(c.options || "").split(",").map((s) => s.trim()).filter(Boolean);
            return `<td><select class="pf-dt-cell" data-col="${esc(ck)}">${opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select></td>`;
          }
          return `<td><input type="${c.type === "number" ? "number" : c.type === "date" ? "date" : "text"}" step="any" class="pf-dt-cell" data-col="${esc(ck)}"></td>`;
        }).join("") + `<td class="text-center"><button type="button" class="btn btn-xs btn-ghost pf-dt-del" style="color:var(--crimson);">✕</button></td>`;
        tr.querySelector(".pf-dt-del").addEventListener("click", () => { tr.remove(); evalCustomPublicForm(); });
        tr.querySelectorAll(".pf-dt-cell").forEach((inp) => inp.addEventListener("input", evalCustomPublicForm));
        tb.appendChild(tr);
        evalCustomPublicForm();
      };
      wrap.querySelector(".pf-dt-add").addEventListener("click", addRow);
      addRow();
      wrapRoot.appendChild(wrap);
      return;
    }

    if (f.type === "signature") {
      const cid = `pf-sig-${idx}`;
      wrap.innerHTML = `
        <label class="lbl ${reqCls}">${esc(f.label)}</label>${helpHtml}
        <div class="sig-box" style="margin-top:0.3rem;">
          <div class="sig-canvas-wrap"><canvas id="${cid}" class="sig-canvas"></canvas></div>
          <div style="margin-top:0.4rem;display:flex;justify-content:flex-end;">
            <button type="button" class="btn btn-xs pf-sig-clr">Clear</button>
          </div>
        </div>`;
      wrapRoot.appendChild(wrap);
      pub.customSigPads[f.key] = createSignaturePad(cid);
      wrap.querySelector(".pf-sig-clr").addEventListener("click", () => pub.customSigPads[f.key]?.clear());
      return;
    }

    if (f.type === "textarea") {
      wrap.innerHTML = `<label class="lbl ${reqCls}">${esc(f.label)}</label><textarea class="inp pf-std" data-key="${esc(f.key)}" rows="3" placeholder="${esc(f.placeholder || "")}" ${reqAttr}></textarea>${helpHtml}`;
    } else if (f.type === "select") {
      const opts = Array.isArray(f.options) ? f.options : String(f.options || "").split(",").map((s) => s.trim()).filter(Boolean);
      wrap.innerHTML = `<label class="lbl ${reqCls}">${esc(f.label)}</label><select class="inp pf-std" data-key="${esc(f.key)}" ${reqAttr}><option value="">— Select —</option>${opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>${helpHtml}`;
    } else if (f.type === "radio") {
      const opts = Array.isArray(f.options) ? f.options : String(f.options || "").split(",").map((s) => s.trim()).filter(Boolean);
      wrap.innerHTML = `<label class="lbl ${reqCls}">${esc(f.label)}</label><div class="radio-inline">${opts.map((o, i) => `<label class="radio-opt"><input type="radio" class="pf-rad" name="pfr_${esc(f.key)}" data-key="${esc(f.key)}" value="${esc(o)}" ${f.required && i === 0 ? "required" : ""}> <span>${esc(o)}</span></label>`).join("")}</div>${helpHtml}`;
    } else if (f.type === "checkbox") {
      const opts = Array.isArray(f.options) ? f.options : String(f.options || "").split(",").map((s) => s.trim()).filter(Boolean);
      wrap.innerHTML = `<label class="lbl ${reqCls}">${esc(f.label)}</label><div class="check-grid">${opts.map((o) => `<label class="check-opt"><input type="checkbox" class="pf-chk" data-key="${esc(f.key)}" value="${esc(o)}"> <span>${esc(o)}</span></label>`).join("")}</div>${helpHtml}`;
    } else {
      const itype = f.type === "number" ? "number" : f.type === "date" ? "date" : f.type === "time" ? "time" : "text";
      wrap.innerHTML = `<label class="lbl ${reqCls}">${esc(f.label)}</label><input type="${itype}" step="any" class="inp pf-std" data-key="${esc(f.key)}" placeholder="${esc(f.placeholder || "")}" ${reqAttr}>${helpHtml}`;
    }
    wrapRoot.appendChild(wrap);
  });

  wrapRoot.querySelectorAll("input,select,textarea").forEach((el) => {
    el.addEventListener("input", evalCustomPublicForm);
    el.addEventListener("change", evalCustomPublicForm);
  });

  resetCustomCaptcha();
  evalCustomPublicForm();
}

function collectCustomPublicValues() {
  const formDef = pub.activeFormDef;
  const data = {};
  const nums = {};
  const root = getEl("pf-fields-wrap");

  (formDef.fields || []).forEach((f) => {
    if (f.type === "section") return;
    const wrap = root.querySelector(`[data-pf-wrap="${CSS.escape(f.key)}"]`);
    if (!wrap || wrap.classList.contains("hidden")) return;

    if (f.type === "matrix") {
      const mVal = {};
      let sum = 0;
      let cnt = 0;
      (f.rows || []).forEach((rLbl, rIdx) => {
        const checked = Array.from(root.querySelectorAll(`input[name="pfm_${CSS.escape(f.key)}_${rIdx}"]:checked`));
        if (f.multiSelect) {
          mVal[rLbl] = checked.map((c) => c.value);
        } else {
          mVal[rLbl] = checked[0]?.value || "";
          const sc = parseFloat(checked[0]?.dataset.score);
          if (Number.isFinite(sc)) { sum += sc; cnt++; }
        }
      });
      data[f.key] = mVal;
      nums[f.key] = cnt ? sum : 0;
      nums[`${f.key}_avg`] = cnt ? sum / cnt : 0;
    } else if (f.type === "table") {
      const tb = wrap.querySelector(".pf-dt-body");
      const tf = wrap.querySelector("tfoot");
      const cols = f.columns || [];
      const rows = [];
      const sums = {};
      tb?.querySelectorAll("tr").forEach((tr) => {
        const obj = {};
        let nonEmpty = false;
        tr.querySelectorAll(".pf-dt-cell").forEach((cell) => {
          obj[cell.dataset.col] = cell.value;
          if (String(cell.value || "").trim()) nonEmpty = true;
          const n = parseFloat(cell.value);
          if (Number.isFinite(n)) sums[cell.dataset.col] = (sums[cell.dataset.col] || 0) + n;
        });
        if (nonEmpty) rows.push(obj);
      });
      data[f.key] = rows;
      nums[`${f.key}_rows`] = rows.length;
      Object.entries(sums).forEach(([ck, tot]) => { nums[`${f.key}_${ck}_sum`] = tot; });
      if (tf) {
        const hasSum = cols.some((c) => c.type === "number" && c.sum);
        tf.classList.toggle("hidden", !hasSum);
        if (hasSum) {
          tf.innerHTML = `<tr>${cols.map((c, ci) => c.type === "number" && c.sum ? `<td class="font-mono" style="padding:0.4rem;">Σ ${(sums[c.key || `c${ci}`] || 0).toFixed(2).replace(/\.00$/, "")}</td>` : `<td style="padding:0.4rem;">${ci === 0 ? "TOTAL" : ""}</td>`).join("")}<td></td></tr>`;
        }
      }
    } else if (f.type === "signature") {
      data[f.key] = pub.customSigPads[f.key]?.toDataURL() || "";
    } else if (f.type === "radio") {
      data[f.key] = root.querySelector(`input[name="pfr_${CSS.escape(f.key)}"]:checked`)?.value || "";
    } else if (f.type === "checkbox") {
      data[f.key] = Array.from(wrap.querySelectorAll(".pf-chk:checked")).map((c) => c.value);
    } else {
      const v = wrap.querySelector(".pf-std")?.value || "";
      data[f.key] = f.type === "number" ? (v === "" ? "" : Number(v)) : sanitizeText(v, 2500);
      if (f.type === "number") {
        const n = parseFloat(v);
        nums[f.key] = Number.isFinite(n) ? n : 0;
      }
    }
  });
  return { data, nums };
}

function evalCustomPublicForm() {
  if (!pub.activeFormDef) return;
  const { data, nums } = collectCustomPublicValues();
  const root = getEl("pf-fields-wrap");

  root.querySelectorAll("[data-cond-key]").forEach((wrap) => {
    const tv = data[wrap.dataset.condKey] ?? "";
    const op = wrap.dataset.condOp || "equals";
    const ev = wrap.dataset.condVal || "";
    let show = true;
    if (op === "equals") show = String(tv) === ev;
    else if (op === "notEquals") show = String(tv) !== ev;
    else if (op === "contains") show = String(Array.isArray(tv) ? tv.join(",") : tv).toLowerCase().includes(ev.toLowerCase());
    else if (op === "gt") show = Number(tv) > Number(ev);
    else if (op === "lt") show = Number(tv) < Number(ev);
    wrap.classList.toggle("hidden", !show);
    wrap.querySelectorAll("input,select,textarea").forEach((el) => {
      if (!show) { el.dataset.wasReq = el.required ? "1" : ""; el.required = false; }
      else if (el.dataset.wasReq === "1") el.required = true;
    });
  });

  const formulas = Array.isArray(pub.activeFormDef.formulas) ? pub.activeFormDef.formulas : [];
  const fBox = getEl("pf-formulas-wrap");
  if (!formulas.length) {
    fBox.classList.add("hidden");
    return;
  }
  fBox.classList.remove("hidden");
  fBox.innerHTML = formulas.map((fm) => {
    const res = evaluateFormula(fm.expr, nums);
    return `
      <div class="alert warn" style="justify-content:space-between;align-items:center;">
        <span><strong>${esc(fm.label || "Score")}:</strong> <span class="font-mono" style="font-weight:800;">${res === null ? "—" : res.toFixed(2)}</span></span>
        ${fm.benchmark ? `<span class="tag tag-brass">Target: ${esc(fm.benchmark)}</span>` : ""}
      </div>`;
  }).join("");
}

async function handleCustomPublicSubmit(e) {
  e.preventDefault();
  const formDef = pub.activeFormDef;
  if (!formDef) return;

  const stVal = getEl("pf-state").value;
  const facId = getEl("pf-facility").value;
  const facObj = pub.facilities.find((f) => f.id === facId);
  if (!stVal || !facObj) return showToast("Please select State and Facility.", "warn");

  if (parseInt(getEl("pf-captcha-a").value, 10) !== pub.customCaptcha.answer) {
    resetCustomCaptcha();
    return showToast("Incorrect anti-bot verification answer.", "err");
  }

  const btn = getEl("pf-submit-btn");
  btn.disabled = true;
  btn.textContent = "Submitting...";

  try {
    const { data, nums } = collectCustomPublicValues();
    if (Array.isArray(formDef.formulas) && formDef.formulas.length) {
      data.__formulas = {};
      formDef.formulas.forEach((fm) => {
        const res = evaluateFormula(fm.expr, nums);
        data.__formulas[fm.label || "KPI"] = res === null ? "—" : res.toFixed(2);
      });
    }
    const piiDefs = (formDef.fields || []).filter((f) => f.type === "pii").map((f) => ({ key: f.key, kind: "id" }));
    const payload = piiDefs.length ? await encryptPIIFields(data, piiDefs) : data;

    const saved = await submitPublicResponse({
      formType: "PUBLIC_FORM",
      formId: formDef.id,
      formName: formDef.name,
      state: stVal,
      facilityId: facObj.id,
      facilityName: facObj.name,
      pkdId: facObj.pkdId || "",
      language: "en",
      payload
    });

    getEl("pub-receipt-title").textContent = "Submission Confirmed";
    getEl("pub-receipt-banner").textContent = `Thank you! Your response for "${formDef.name}" has been recorded securely.`;
    getEl("pub-receipt-summary").textContent = `Reference ID: ${saved.id}\nFacility: ${facObj.name} (${stVal})\nSubmitted: ${new Date().toLocaleString("en-MY")}`;
    getEl("pub-receipt-done").textContent = "Close";
    openModal("modal-pub-receipt");

    renderCustomPublicForm(formDef);
    showToast("Response submitted successfully.", "ok");
  } catch (err) {
    showToast(err?.message || "Submission failed.", "err");
  } finally {
    btn.disabled = false;
    btn.textContent = "Submit Response";
  }
}

async function activateMode(modeKey) {
  const isMypsq = !modeKey || modeKey === "MYPSQ" || modeKey === "mypsq";
  pub.activeMode = isMypsq ? "MYPSQ" : modeKey;

  getEl("pub-mypsq-wrap").classList.toggle("hidden", !isMypsq);
  getEl("pub-custom-wrap").classList.toggle("hidden", isMypsq);
  getEl("pub-lang-wrap").classList.toggle("hidden", !isMypsq);

  if (isMypsq) {
    renderMypsqUi();
    return;
  }

  let def = pub.publicForms.find((f) => f.id === modeKey);
  if (!def) {
    try {
      const fetched = await getFormDefinition(modeKey);
      if (fetched && fetched.isPublic && fetched.active !== false) def = fetched;
    } catch {
      def = null;
    }
  }
  if (!def) {
    showToast("Requested public form is unavailable. Defaulting to MyPSQ.", "warn");
    getEl("pub-form-switcher").value = "MYPSQ";
    await activateMode("MYPSQ");
    return;
  }
  renderCustomPublicForm(def);
}

export async function initPublicPortal() {
  applyPreferences();
  checkInAppWebView();

  const crestEl = getEl("pub-crest");
  if (crestEl) crestEl.innerHTML = getCrestMarkup("Ministry of Health Malaysia");

  const urlLang = (pub.params.get("language") || "").toLowerCase();
  if (urlLang && TRANSLATIONS[urlLang]) pub.lang = urlLang;
  getEl("pub-lang-select").value = pub.lang;

  const [facilities, publicForms] = await Promise.all([
    listFacilities(),
    listFormDefinitions(true).catch(() => [])
  ]);
  pub.facilities = facilities;
  pub.publicForms = publicForms.filter((f) => f.active !== false);

  const switcher = getEl("pub-form-switcher");
  switcher.innerHTML = `<option value="MYPSQ">MyPSQ — Malaysia Patient Satisfaction Questionnaire</option>` +
    pub.publicForms.map((f) => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join("");

  switcher.addEventListener("change", (e) => activateMode(e.target.value));
  getEl("pub-lang-select").addEventListener("change", (e) => {
    pub.lang = e.target.value;
    renderMypsqUi();
  });
  getEl("pub-theme-btn").addEventListener("click", toggleTheme);
  getEl("pub-print-btn").addEventListener("click", () => window.print());
  getEl("pub-reset-btn").addEventListener("click", () => {
    if (pub.activeMode === "MYPSQ") resetMypsqInputs();
    else if (pub.activeFormDef) renderCustomPublicForm(pub.activeFormDef);
    showToast("Form reset.", "info");
  });

  getEl("mypsq-state").addEventListener("change", () => {
    populateMypsqHospitals(getEl("mypsq-state").value);
    refreshMypsqQuota();
  });
  getEl("mypsq-hospital").addEventListener("change", refreshMypsqQuota);
  getEl("mypsq-form").addEventListener("submit", handleMypsqSubmit);
  getEl("pf-form").addEventListener("submit", handleCustomPublicSubmit);

  getEl("pub-receipt-close").addEventListener("click", () => closeModal("modal-pub-receipt"));
  getEl("pub-receipt-done").addEventListener("click", () => closeModal("modal-pub-receipt"));
  getEl("pub-receipt-print").addEventListener("click", () => window.print());
  getEl("modal-pub-receipt").addEventListener("click", (e) => {
    if (e.target.id === "modal-pub-receipt") closeModal("modal-pub-receipt");
  });

  resetMypsqCaptcha();
  resetCustomCaptcha();

  const reqFormId = pub.params.get("formId") || "MYPSQ";
  if (reqFormId !== "MYPSQ" && pub.publicForms.some((f) => f.id === reqFormId)) {
    switcher.value = reqFormId;
  }

  getEl("pub-loading").classList.add("hidden");
  await activateMode(reqFormId);
}
