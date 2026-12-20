export const STATES = [
  "Johor",
  "Kedah",
  "Kelantan",
  "Melaka",
  "Negeri Sembilan",
  "Pahang",
  "Perak",
  "Perlis",
  "Pulau Pinang",
  "Sabah",
  "Sarawak",
  "Selangor",
  "Terengganu",
  "WP Kuala Lumpur & Putrajaya",
  "WP Labuan"
];

export const STATE_COORDS = {
  "Perlis": [6.4449, 100.2048],
  "Kedah": [6.1184, 100.3685],
  "Pulau Pinang": [5.4141, 100.3288],
  "Perak": [4.5975, 101.0901],
  "Selangor": [3.0738, 101.5183],
  "WP Kuala Lumpur & Putrajaya": [3.1390, 101.6869],
  "Negeri Sembilan": [2.7258, 101.9424],
  "Melaka": [2.1896, 102.2501],
  "Johor": [1.4927, 103.7414],
  "Pahang": [3.8126, 103.3256],
  "Terengganu": [5.3117, 103.1324],
  "Kelantan": [6.1254, 102.2381],
  "Sabah": [5.9788, 116.0753],
  "WP Labuan": [5.2831, 115.2308],
  "Sarawak": [1.5533, 110.3592]
};

export const HOSPITAL_COORDS = {
  HKL: [3.1714, 101.7016],
  HPJ: [2.9293, 101.6743],
  HRC: [3.1008, 101.7279],
  IPR: [3.1725, 101.7002],
  IKN: [2.9275, 101.6758],
  HTA: [3.1731, 101.7034],
  PDN: [3.1748, 101.7082],
  HTF: [6.4408, 100.1912],
  "HSB-AS": [6.1489, 100.4063],
  HSAH: [5.6695, 100.5177],
  HKUL: [5.3941, 100.5732],
  HSM: [6.3264, 99.7985],
  HPP: [5.4172, 100.3114],
  HSJ: [5.3945, 100.4083],
  HRPB: [4.6038, 101.0906],
  HTPG: [4.8530, 100.7376],
  HSMJ: [4.1859, 100.6612],
  HTI: [4.0063, 101.0401],
  HTAR: [3.0197, 101.4401],
  HSIS: [2.9765, 101.7200],
  HSLY: [3.2423, 101.6462],
  HAMP: [3.1282, 101.7634],
  "HSA-S": [3.0713, 101.4897],
  HSB: [3.2199, 101.5831],
  HTPN: [2.9930, 101.7927],
  HCYJ: [2.9213, 101.6559],
  HTJ: [2.7087, 101.9442],
  HTAN: [2.7393, 102.2486],
  HM: [2.2173, 102.2614],
  HSAJB: [1.4586, 103.7458],
  HSI: [1.5467, 103.7908],
  HSNI: [1.8384, 102.9410],
  HEBHK: [2.0211, 103.3563],
  HPSF: [2.0574, 102.5743],
  HTAA: [3.8007, 103.3212],
  HoSHAS: [3.4557, 102.4534],
  HSNZ: [5.3249, 103.1516],
  HKMN: [4.2332, 103.4216],
  HRPZII: [6.1246, 102.2458],
  HSIP: [5.5152, 102.2121],
  HQE: [5.9585, 116.0736],
  HQE2: [5.9565, 116.0897],
  HWKKS: [6.0063, 116.1206],
  HTW: [4.2484, 117.8935],
  HDOK: [5.8471, 118.1008],
  HUS: [1.5439, 110.3396],
  HSIBU: [2.2994, 111.8861],
  HMIRI: [4.3746, 113.9977],
  HBTU: [3.2089, 113.0695],
  HLAB: [5.2917, 115.2392]
};

export const STATE_ZONES = {
  "Perlis": "Northern Zone Hospital",
  "Kedah": "Northern Zone Hospital",
  "Pulau Pinang": "Northern Zone Hospital",
  "Perak": "Northern Zone Hospital",
  "Selangor": "Central Zone Hospital",
  "WP Kuala Lumpur & Putrajaya": "Central Zone Hospital",
  "Negeri Sembilan": "Southern Zone Hospital",
  "Melaka": "Southern Zone Hospital",
  "Johor": "Southern Zone Hospital",
  "Pahang": "Eastern Zone Hospital",
  "Terengganu": "Eastern Zone Hospital",
  "Kelantan": "Eastern Zone Hospital",
  "Sabah": "East Malaysia Hospital",
  "Sarawak": "East Malaysia Hospital",
  "WP Labuan": "East Malaysia Hospital"
};

export const PROGRAMS = [
  "Medical Programme",
  "Public Health Programme",
  "Oral Health Programme",
  "Pharmaceutical Services Programme",
  "Food Safety & Quality Programme",
  "Research & Technical Support"
];

export const FACILITY_TYPES = [
  "State Hospital",
  "Major Specialist Hospital",
  "Minor Specialist Hospital",
  "Non-Specialist Hospital",
  "Special Medical Institution",
  "Health Clinic (KK)",
  "Dental Clinic (KP)",
  "District Health Office (PKD)",
  "District Dental Office (PKPD)",
  "State Health Department (JKN)",
  "MoH Headquarters (HQ)",
  "University Hospital",
  "Military Hospital",
  "Private Hospital"
];

export const KPI_FACILITY_TYPES = [
  "Type 1",
  "Type 2",
  "Type 3",
  "Type 4",
  "Type 5",
  "Standalone",
  "Unassigned"
];

export function inferKpiFacilityType(type) {
  if (type === "State Hospital") return "Type 1";
  if (type === "Major Specialist Hospital") return "Type 2";
  if (type === "Minor Specialist Hospital") return "Type 3";
  if (type === "Non-Specialist Hospital") return "Type 4";
  if (type === "Special Medical Institution") return "Type 5";
  if (type === "Health Clinic (KK)" || type === "Dental Clinic (KP)") return "Standalone";
  return "Unassigned";
}

export const DIRECT_HQ_FACILITIES = [
  "Hospital Kuala Lumpur",
  "Institut Kanser Negara",
  "Pusat Darah Negara"
];

export const DEFAULT_SYSTEM_SETTINGS = {
  registrationOpen: true,
  maintenanceMode: false,
  serviceMenuEnabled: true,
  directHqFacilities: [...DIRECT_HQ_FACILITIES]
};

export const INITIATIVES = [
  "IR 3.0 & RCA²",
  "MDRO 2.0 Surveillance",
  "MyMedical KPI (HPIA & CliSQi)",
  "Woundcare Registry",
  "MyPSQ Patient Satisfaction",
  "OSH & NADOPOD",
  "Primary Care Quality",
  "Oral Health Quality",
  "Medication Safety (MERS)",
  "Custom Surveillances"
];

export const DEFAULT_WORKFLOWS = {
  IR: {
    moduleId: "IR",
    label: "Incident Reporting (IR 3.0)",
    hospitalStages: ["FACILITY_APPROVER", "JKN", "HQ", "COMMITTEE"],
    primaryCareStages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ", "COMMITTEE"],
    slaDays: 5,
    requireCommitteeOnSevere: true,
    allowSkipPkdForHospital: true,
    directHqFacilities: [...DIRECT_HQ_FACILITIES]
  },
  RCA: {
    moduleId: "RCA",
    label: "Root Cause Analysis (RCA²)",
    hospitalStages: ["FACILITY_APPROVER", "JKN", "HQ", "COMMITTEE"],
    primaryCareStages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ", "COMMITTEE"],
    slaDays: 45,
    requireStrongAction: true,
    allowSkipPkdForHospital: true,
    directHqFacilities: [...DIRECT_HQ_FACILITIES]
  },
  MDRO: {
    moduleId: "MDRO",
    label: "MDRO 2.0 Surveillance",
    hospitalStages: ["FACILITY_APPROVER", "JKN", "HQ"],
    primaryCareStages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ"],
    slaDays: 10,
    requireStrongAction: false,
    allowSkipPkdForHospital: true,
    directHqFacilities: [...DIRECT_HQ_FACILITIES]
  },
  KPI: {
    moduleId: "KPI",
    label: "National KPI (HPIA & CliSQi)",
    hospitalStages: ["FACILITY_APPROVER", "JKN", "HQ"],
    primaryCareStages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ"],
    slaDays: 14,
    allowSkipPkdForHospital: true,
    directHqFacilities: [...DIRECT_HQ_FACILITIES]
  },
  WOUNDCARE: {
    moduleId: "WOUNDCARE",
    label: "KKM Woundcare Registry",
    hospitalStages: ["FACILITY_APPROVER", "JKN", "HQ"],
    primaryCareStages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ"],
    slaDays: 14,
    allowSkipPkdForHospital: true,
    directHqFacilities: [...DIRECT_HQ_FACILITIES]
  },
  CUSTOM: {
    moduleId: "CUSTOM",
    label: "Custom Surveillance Instruments",
    hospitalStages: ["FACILITY_APPROVER", "JKN", "HQ"],
    primaryCareStages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ"],
    slaDays: 14,
    allowSkipPkdForHospital: true,
    directHqFacilities: [...DIRECT_HQ_FACILITIES]
  },
  PUBLIC: {
    moduleId: "PUBLIC",
    label: "Public Feedback & MyPSQ",
    hospitalStages: ["FACILITY_APPROVER", "JKN", "HQ"],
    primaryCareStages: ["FACILITY_APPROVER", "PKD", "JKN", "HQ"],
    slaDays: 7,
    allowSkipPkdForHospital: true,
    directHqFacilities: [...DIRECT_HQ_FACILITIES]
  }
};

export const DEFAULT_SURVEILLANCE_CATALOG = [
  {
    id: "mod-ir",
    moduleKey: "IR",
    name: "Incident Reporting (IR 3.0)",
    shortName: "IR 3.0",
    subtitle: "Patient safety incident capture, digital sign-off & RCA² linkage",
    category: "Patient Safety",
    kind: "BUILTIN",
    applicablePrograms: ["ALL"],
    program: "ALL",
    order: 10,
    active: true,
    icon: "shield",
    color: "crimson"
  },
  {
    id: "mod-rca",
    moduleKey: "RCA",
    name: "Root Cause Analysis (RCA²)",
    shortName: "RCA²",
    subtitle: "London Protocol Fishbone, 5 Rules of Causation & Action Plans",
    category: "Patient Safety",
    kind: "BUILTIN",
    applicablePrograms: ["ALL"],
    program: "ALL",
    order: 20,
    active: true,
    icon: "git",
    color: "brass"
  },
  {
    id: "mod-mdro",
    moduleKey: "MDRO",
    name: "MDRO 2.0 Surveillance",
    shortName: "MDRO 2.0",
    subtitle: "Active laboratory surveillance, Rapid Grid, Clusters & HA-BSI",
    category: "Infection Control",
    kind: "BUILTIN",
    applicablePrograms: ["Medical Programme"],
    program: "Medical Programme",
    order: 30,
    active: true,
    icon: "bio",
    color: "accent"
  },
  {
    id: "mod-kpi",
    moduleKey: "KPI",
    name: "MyMedical KPI (HPIA & CliSQi)",
    shortName: "National KPI",
    subtitle: "HPIA/CliSQi & Programme KPIs, Report Card Benchmarking & PVF",
    category: "Performance & KPI",
    kind: "BUILTIN",
    applicablePrograms: ["ALL"],
    program: "ALL",
    order: 40,
    active: true,
    icon: "kpi",
    color: "emerald"
  },
  {
    id: "mod-woundcare",
    moduleKey: "WOUNDCARE",
    name: "KKM Woundcare Registry",
    shortName: "Woundcare",
    subtitle: "Longitudinal wound episodes, follow-ups, Rapid Grid & PER reports",
    category: "Clinical Registries",
    kind: "BUILTIN",
    applicablePrograms: ["Medical Programme", "Public Health Programme"],
    program: "ALL",
    order: 50,
    active: true,
    icon: "pulse",
    color: "violet"
  }
];

const RAW_HOSPITALS = [
  ["HKL", "Hospital Kuala Lumpur", "State Hospital", "WP Kuala Lumpur & Putrajaya"],
  ["HPJ", "Hospital Putrajaya", "Major Specialist Hospital", "WP Kuala Lumpur & Putrajaya"],
  ["HRC", "Hospital Rehabilitasi Cheras", "Special Medical Institution", "WP Kuala Lumpur & Putrajaya"],
  ["IPR", "Institut Perubatan Respiratori", "Special Medical Institution", "WP Kuala Lumpur & Putrajaya"],
  ["IKN", "Institut Kanser Negara", "Special Medical Institution", "WP Kuala Lumpur & Putrajaya"],
  ["PDN", "Pusat Darah Negara", "Special Medical Institution", "WP Kuala Lumpur & Putrajaya"],
  ["HTA", "Hospital Tunku Azizah", "Special Medical Institution", "WP Kuala Lumpur & Putrajaya"],
  ["HTF", "Hospital Tuanku Fauziah, Kangar", "State Hospital", "Perlis"],
  ["HSB-AS", "Hospital Sultanah Bahiyah, Alor Setar", "State Hospital", "Kedah"],
  ["HSAH", "Hospital Sultan Abdul Halim, Sungai Petani", "Major Specialist Hospital", "Kedah"],
  ["HKUL", "Hospital Kulim", "Major Specialist Hospital", "Kedah"],
  ["HSM", "Hospital Sultanah Maliha, Langkawi", "Minor Specialist Hospital", "Kedah"],
  ["HPEND", "Hospital Pendang", "Minor Specialist Hospital", "Kedah"],
  ["HBAL", "Hospital Baling", "Non-Specialist Hospital", "Kedah"],
  ["HJIT", "Hospital Jitra", "Non-Specialist Hospital", "Kedah"],
  ["HSIK", "Hospital Sik", "Non-Specialist Hospital", "Kedah"],
  ["HKN", "Hospital Kuala Nerang", "Non-Specialist Hospital", "Kedah"],
  ["HYAN", "Hospital Yan", "Non-Specialist Hospital", "Kedah"],
  ["HPP", "Hospital Pulau Pinang", "State Hospital", "Pulau Pinang"],
  ["HSJ", "Hospital Seberang Jaya", "Major Specialist Hospital", "Pulau Pinang"],
  ["HBM", "Hospital Bukit Mertajam", "Minor Specialist Hospital", "Pulau Pinang"],
  ["HKB", "Hospital Kepala Batas", "Minor Specialist Hospital", "Pulau Pinang"],
  ["HSBK", "Hospital Sungai Bakap", "Non-Specialist Hospital", "Pulau Pinang"],
  ["HBP", "Hospital Balik Pulau", "Non-Specialist Hospital", "Pulau Pinang"],
  ["HRPB", "Hospital Raja Permaisuri Bainun, Ipoh", "State Hospital", "Perak"],
  ["HTPG", "Hospital Taiping", "Major Specialist Hospital", "Perak"],
  ["HSMJ", "Hospital Seri Manjung", "Major Specialist Hospital", "Perak"],
  ["HTI", "Hospital Teluk Intan", "Major Specialist Hospital", "Perak"],
  ["HSR", "Hospital Slim River", "Minor Specialist Hospital", "Perak"],
  ["HKK", "Hospital Kuala Kangsar", "Non-Specialist Hospital", "Perak"],
  ["HGRK", "Hospital Gerik", "Non-Specialist Hospital", "Perak"],
  ["HSIK-P", "Hospital Seri Iskandar", "Non-Specialist Hospital", "Perak"],
  ["HSEL-P", "Hospital Selama", "Non-Specialist Hospital", "Perak"],
  ["HPB", "Hospital Parit Buntar", "Non-Specialist Hospital", "Perak"],
  ["HSS", "Hospital Sungai Siput", "Non-Specialist Hospital", "Perak"],
  ["HBG", "Hospital Batu Gajah", "Non-Specialist Hospital", "Perak"],
  ["HKPR", "Hospital Kampar", "Non-Specialist Hospital", "Perak"],
  ["HTAP", "Hospital Tapah", "Non-Specialist Hospital", "Perak"],
  ["HBUK", "Hospital Bahagia Ulu Kinta", "Special Medical Institution", "Perak"],
  ["HTAR", "Hospital Tengku Ampuan Rahimah, Klang", "State Hospital", "Selangor"],
  ["HSIS", "Hospital Sultan Idris Shah, Serdang", "Major Specialist Hospital", "Selangor"],
  ["HSLY", "Hospital Selayang", "Major Specialist Hospital", "Selangor"],
  ["HAMP", "Hospital Ampang", "Major Specialist Hospital", "Selangor"],
  ["HSA-S", "Hospital Shah Alam", "Major Specialist Hospital", "Selangor"],
  ["HSB", "Hospital Sungai Buloh", "Major Specialist Hospital", "Selangor"],
  ["HTPN", "Hospital Tengku Permaisuri Norashikin, Kajang", "Major Specialist Hospital", "Selangor"],
  ["HCYJ", "Hospital Cyberjaya", "Major Specialist Hospital", "Selangor"],
  ["HBTG", "Hospital Banting", "Minor Specialist Hospital", "Selangor"],
  ["HTK", "Hospital Tanjung Karang", "Non-Specialist Hospital", "Selangor"],
  ["HTAJ", "Hospital Tengku Ampuan Jemaah, Sabak Bernam", "Non-Specialist Hospital", "Selangor"],
  ["HKKB", "Hospital Kuala Kubu Baru", "Non-Specialist Hospital", "Selangor"],
  ["HOAG", "Hospital Orang Asli, Gombak", "Non-Specialist Hospital", "Selangor"],
  ["HTJ", "Hospital Tuanku Ja'afar, Seremban", "State Hospital", "Negeri Sembilan"],
  ["HTAN", "Hospital Tuanku Ampuan Najihah, Kuala Pilah", "Major Specialist Hospital", "Negeri Sembilan"],
  ["HPD", "Hospital Port Dickson", "Minor Specialist Hospital", "Negeri Sembilan"],
  ["HTMP", "Hospital Tampin", "Non-Specialist Hospital", "Negeri Sembilan"],
  ["HJMP", "Hospital Jempol", "Non-Specialist Hospital", "Negeri Sembilan"],
  ["HRMB", "Hospital Rembau", "Non-Specialist Hospital", "Negeri Sembilan"],
  ["HJLB", "Hospital Jelebu", "Non-Specialist Hospital", "Negeri Sembilan"],
  ["HM", "Hospital Melaka", "State Hospital", "Melaka"],
  ["HAG", "Hospital Alor Gajah", "Minor Specialist Hospital", "Melaka"],
  ["HJAS", "Hospital Jasin", "Non-Specialist Hospital", "Melaka"],
  ["HSAJB", "Hospital Sultanah Aminah, Johor Bahru", "State Hospital", "Johor"],
  ["HSI", "Hospital Sultan Ismail, Johor Bahru", "Major Specialist Hospital", "Johor"],
  ["HPG", "Hospital Pasir Gudang", "Major Specialist Hospital", "Johor"],
  ["HSNI", "Hospital Sultanah Nora Ismail, Batu Pahat", "Major Specialist Hospital", "Johor"],
  ["HEBHK", "Hospital Enche' Besar Hajjah Khalsom, Kluang", "Major Specialist Hospital", "Johor"],
  ["HPSF", "Hospital Pakar Sultanah Fatimah, Muar", "Major Specialist Hospital", "Johor"],
  ["HSEG", "Hospital Segamat", "Minor Specialist Hospital", "Johor"],
  ["HKT", "Hospital Kota Tinggi", "Non-Specialist Hospital", "Johor"],
  ["HPON", "Hospital Pontian", "Non-Specialist Hospital", "Johor"],
  ["HTGK", "Hospital Tangkak", "Non-Specialist Hospital", "Johor"],
  ["HMRS", "Hospital Mersing", "Non-Specialist Hospital", "Johor"],
  ["HTSMTI", "Hospital Temenggong Seri Maharaja Tun Ibrahim, Kulai", "Non-Specialist Hospital", "Johor"],
  ["HPRM", "Hospital Permai", "Special Medical Institution", "Johor"],
  ["HTAA", "Hospital Tengku Ampuan Afzan, Kuantan", "State Hospital", "Pahang"],
  ["HoSHAS", "Hospital Sultan Hj. Ahmad Shah, Temerloh", "Major Specialist Hospital", "Pahang"],
  ["HKL-P", "Hospital Kuala Lipis", "Minor Specialist Hospital", "Pahang"],
  ["HPKN", "Hospital Pekan", "Minor Specialist Hospital", "Pahang"],
  ["HBTG-P", "Hospital Bentong", "Non-Specialist Hospital", "Pahang"],
  ["HRAUB", "Hospital Raub", "Non-Specialist Hospital", "Pahang"],
  ["HJRT", "Hospital Jerantut", "Non-Specialist Hospital", "Pahang"],
  ["HJGK", "Hospital Jengka", "Non-Specialist Hospital", "Pahang"],
  ["HBERA", "Hospital Bera", "Non-Specialist Hospital", "Pahang"],
  ["HMDS", "Hospital Muadzam Shah", "Non-Specialist Hospital", "Pahang"],
  ["HRMP", "Hospital Rompin", "Non-Specialist Hospital", "Pahang"],
  ["HSHK", "Hospital Sultanah Hajjah Kalsom, Cameron Highlands", "Non-Specialist Hospital", "Pahang"],
  ["HSNZ", "Hospital Sultanah Nur Zahirah, Kuala Terengganu", "State Hospital", "Terengganu"],
  ["HKMN", "Hospital Kemaman", "Major Specialist Hospital", "Terengganu"],
  ["HDGN", "Hospital Dungun", "Minor Specialist Hospital", "Terengganu"],
  ["HBST", "Hospital Besut", "Non-Specialist Hospital", "Terengganu"],
  ["HHT", "Hospital Hulu Terengganu", "Non-Specialist Hospital", "Terengganu"],
  ["HSET", "Hospital Setiu", "Non-Specialist Hospital", "Terengganu"],
  ["HRPZII", "Hospital Raja Perempuan Zainab II, Kota Bharu", "State Hospital", "Kelantan"],
  ["HSIP", "Hospital Sultan Ismail Petra, Kuala Krai", "Major Specialist Hospital", "Kelantan"],
  ["HTM", "Hospital Tanah Merah", "Minor Specialist Hospital", "Kelantan"],
  ["HPM", "Hospital Pasir Mas", "Non-Specialist Hospital", "Kelantan"],
  ["HMCH", "Hospital Machang", "Non-Specialist Hospital", "Kelantan"],
  ["HTA-K", "Hospital Tengku Anis, Pasir Puteh", "Non-Specialist Hospital", "Kelantan"],
  ["HTMP-K", "Hospital Tumpat", "Non-Specialist Hospital", "Kelantan"],
  ["HJELI", "Hospital Jeli", "Non-Specialist Hospital", "Kelantan"],
  ["HBCH", "Hospital Bachok", "Non-Specialist Hospital", "Kelantan"],
  ["HGM", "Hospital Gua Musang", "Non-Specialist Hospital", "Kelantan"],
  ["HQE", "Hospital Queen Elizabeth", "State Hospital", "Sabah"],
  ["HQE2", "Hospital Queen Elizabeth II", "Major Specialist Hospital", "Sabah"],
  ["HWKKS", "Hospital Wanita dan Kanak-Kanak, Likas", "Major Specialist Hospital", "Sabah"],
  ["HTW", "Hospital Tawau", "Major Specialist Hospital", "Sabah"],
  ["HDOK", "Hospital Duchess of Kent, Sandakan", "Major Specialist Hospital", "Sabah"],
  ["HLD", "Hospital Lahad Datu", "Major Specialist Hospital", "Sabah"],
  ["HKGU", "Hospital Keningau", "Major Specialist Hospital", "Sabah"],
  ["HMBP", "Hospital Mesra Bukit Padang", "Special Medical Institution", "Sabah"],
  ["HBF", "Hospital Beaufort", "Minor Specialist Hospital", "Sabah"],
  ["HKUN", "Hospital Kunak", "Non-Specialist Hospital", "Sabah"],
  ["HPPR", "Hospital Papar", "Non-Specialist Hospital", "Sabah"],
  ["HSMP", "Hospital Semporna", "Non-Specialist Hospital", "Sabah"],
  ["HKP", "Hospital Kuala Penyu", "Non-Specialist Hospital", "Sabah"],
  ["HRNU", "Hospital Ranau", "Non-Specialist Hospital", "Sabah"],
  ["HTBN", "Hospital Tambunan", "Non-Specialist Hospital", "Sabah"],
  ["HTNM", "Hospital Tenom", "Non-Specialist Hospital", "Sabah"],
  ["HKBT", "Hospital Kinabatangan", "Non-Specialist Hospital", "Sabah"],
  ["HKM", "Hospital Kota Marudu", "Non-Specialist Hospital", "Sabah"],
  ["HKBD", "Hospital Kota Belud", "Non-Specialist Hospital", "Sabah"],
  ["HPTS", "Hospital Pitas", "Non-Specialist Hospital", "Sabah"],
  ["HTRN", "Hospital Tuaran", "Non-Specialist Hospital", "Sabah"],
  ["HBLR", "Hospital Beluran", "Non-Specialist Hospital", "Sabah"],
  ["HKDT", "Hospital Kudat", "Non-Specialist Hospital", "Sabah"],
  ["HSPT", "Hospital Sipitang", "Non-Specialist Hospital", "Sabah"],
  ["HUS", "Hospital Umum Sarawak, Kuching", "State Hospital", "Sarawak"],
  ["HSIBU", "Hospital Sibu", "Major Specialist Hospital", "Sarawak"],
  ["HMIRI", "Hospital Miri", "Major Specialist Hospital", "Sarawak"],
  ["PJS", "Pusat Jantung Sarawak", "Special Medical Institution", "Sarawak"],
  ["HBTU", "Hospital Bintulu", "Major Specialist Hospital", "Sarawak"],
  ["HSA-SW", "Hospital Sri Aman", "Minor Specialist Hospital", "Sarawak"],
  ["HSRK", "Hospital Sarikei", "Minor Specialist Hospital", "Sarawak"],
  ["HKPT", "Hospital Kapit", "Minor Specialist Hospital", "Sarawak"],
  ["HLBG", "Hospital Limbang", "Minor Specialist Hospital", "Sarawak"],
  ["HSRN", "Hospital Serian", "Non-Specialist Hospital", "Sarawak"],
  ["HLDU", "Hospital Lundu", "Non-Specialist Hospital", "Sarawak"],
  ["HBTG-S", "Hospital Betong", "Non-Specialist Hospital", "Sarawak"],
  ["HKNW", "Hospital Kanowit", "Non-Specialist Hospital", "Sarawak"],
  ["HLWS", "Hospital Lawas", "Non-Specialist Hospital", "Sarawak"],
  ["HDLT", "Hospital Dalat", "Non-Specialist Hospital", "Sarawak"],
  ["HSTK", "Hospital Saratok", "Non-Specialist Hospital", "Sarawak"],
  ["HSMJ-S", "Hospital Simunjan", "Non-Specialist Hospital", "Sarawak"],
  ["HRCBM", "Hospital Rajah Charles Brooke Memorial", "Special Medical Institution", "Sarawak"],
  ["HBAU", "Hospital Bau", "Non-Specialist Hospital", "Sarawak"],
  ["HDRO", "Hospital Daro", "Non-Specialist Hospital", "Sarawak"],
  ["HMRD", "Hospital Marudi", "Non-Specialist Hospital", "Sarawak"],
  ["HMKH", "Hospital Mukah", "Non-Specialist Hospital", "Sarawak"],
  ["HSNT", "Hospital Sentosa", "Special Medical Institution", "Sarawak"],
  ["HLAB", "Hospital Labuan", "Minor Specialist Hospital", "WP Labuan"]
];

const RAW_ADMIN_AND_PRIMARY = [
  ["IPKKM", "Ministry of Health Headquarters (IPKKM Putrajaya)", "MoH Headquarters (HQ)", "WP Kuala Lumpur & Putrajaya", "Medical Programme"],
  ["JKN-SEL", "Jabatan Kesihatan Negeri Selangor", "State Health Department (JKN)", "Selangor", "Medical Programme"],
  ["JKN-JHR", "Jabatan Kesihatan Negeri Johor", "State Health Department (JKN)", "Johor", "Medical Programme"],
  ["JKN-KLP", "Jabatan Kesihatan WP Kuala Lumpur & Putrajaya", "State Health Department (JKN)", "WP Kuala Lumpur & Putrajaya", "Medical Programme"],
  ["JKN-PRK", "Jabatan Kesihatan Negeri Perak", "State Health Department (JKN)", "Perak", "Medical Programme"],
  ["JKN-PNG", "Jabatan Kesihatan Negeri Pulau Pinang", "State Health Department (JKN)", "Pulau Pinang", "Medical Programme"],
  ["JKN-KDH", "Jabatan Kesihatan Negeri Kedah", "State Health Department (JKN)", "Kedah", "Medical Programme"],
  ["JKN-PLS", "Jabatan Kesihatan Negeri Perlis", "State Health Department (JKN)", "Perlis", "Medical Programme"],
  ["JKN-NS", "Jabatan Kesihatan Negeri Sembilan", "State Health Department (JKN)", "Negeri Sembilan", "Medical Programme"],
  ["JKN-MLK", "Jabatan Kesihatan Negeri Melaka", "State Health Department (JKN)", "Melaka", "Medical Programme"],
  ["JKN-PHG", "Jabatan Kesihatan Negeri Pahang", "State Health Department (JKN)", "Pahang", "Medical Programme"],
  ["JKN-TRG", "Jabatan Kesihatan Negeri Terengganu", "State Health Department (JKN)", "Terengganu", "Medical Programme"],
  ["JKN-KTN", "Jabatan Kesihatan Negeri Kelantan", "State Health Department (JKN)", "Kelantan", "Medical Programme"],
  ["JKN-SBH", "Jabatan Kesihatan Negeri Sabah", "State Health Department (JKN)", "Sabah", "Medical Programme"],
  ["JKN-SWK", "Jabatan Kesihatan Negeri Sarawak", "State Health Department (JKN)", "Sarawak", "Medical Programme"],
  ["JKN-LBN", "Jabatan Kesihatan WP Labuan", "State Health Department (JKN)", "WP Labuan", "Medical Programme"],
  ["PKD-PTG", "Pejabat Kesihatan Daerah Petaling", "District Health Office (PKD)", "Selangor", "Public Health Programme"],
  ["PKD-JB", "Pejabat Kesihatan Daerah Johor Bahru", "District Health Office (PKD)", "Johor", "Public Health Programme"],
  ["PKD-KTG", "Pejabat Kesihatan Daerah Kinta", "District Health Office (PKD)", "Perak", "Public Health Programme"],
  ["PKD-KCH", "Pejabat Kesihatan Bahagian Kuching", "District Health Office (PKD)", "Sarawak", "Public Health Programme"],
  ["PKD-KK", "Pejabat Kesihatan Kawasan Kota Kinabalu", "District Health Office (PKD)", "Sabah", "Public Health Programme"],
  ["KK-SA", "Klinik Kesihatan Shah Alam", "Health Clinic (KK)", "Selangor", "Public Health Programme", "fac-pkd-ptg"],
  ["KK-PJ", "Klinik Kesihatan Kelana Jaya", "Health Clinic (KK)", "Selangor", "Public Health Programme", "fac-pkd-ptg"],
  ["KK-JB", "Klinik Kesihatan Mahmoodiah, Johor Bahru", "Health Clinic (KK)", "Johor", "Public Health Programme", "fac-pkd-jb"],
  ["KK-KL", "Klinik Kesihatan Kuala Lumpur", "Health Clinic (KK)", "WP Kuala Lumpur & Putrajaya", "Public Health Programme"],
  ["KP-PJ", "Klinik Pergigian Petaling Jaya", "Dental Clinic (KP)", "Selangor", "Oral Health Programme", "fac-pkd-ptg"],
  ["KP-KL", "Klinik Pergigian Cahaya Suria", "Dental Clinic (KP)", "WP Kuala Lumpur & Putrajaya", "Oral Health Programme"]
];

export const BASE_FACILITIES = [
  ...RAW_HOSPITALS.map(([code, name, type, state]) => {
    const coords = HOSPITAL_COORDS[code] || STATE_COORDS[state] || [3.139, 101.6869];
    return {
      id: `fac-${code.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      code,
      name,
      type,
      kpiType: inferKpiFacilityType(type),
      state,
      zone: STATE_ZONES[state] || "Central Zone Hospital",
      program: "Medical Programme",
      pkdId: "",
      lat: coords[0],
      lng: coords[1],
      active: true,
      builtIn: true
    };
  }),
  ...RAW_ADMIN_AND_PRIMARY.map(([code, name, type, state, program, pkdId]) => {
    const coords = HOSPITAL_COORDS[code] || STATE_COORDS[state] || [3.139, 101.6869];
    return {
      id: `fac-${code.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      code,
      name,
      type,
      kpiType: inferKpiFacilityType(type),
      state,
      zone: STATE_ZONES[state] || "Central Zone Hospital",
      program: program || "Public Health Programme",
      pkdId: pkdId || "",
      lat: coords[0],
      lng: coords[1],
      active: true,
      builtIn: true
    };
  })
];

export function mergeFacilities(customList = []) {
  const map = new Map();
  BASE_FACILITIES.forEach((f) => map.set(f.id, f));
  (customList || []).forEach((f) => {
    if (f && f.id) {
      const base = map.get(f.id);
      const stateCoords = STATE_COORDS[f.state] || [3.139, 101.6869];
      map.set(f.id, {
        ...(base || {}),
        ...f,
        kpiType: f.kpiType || base?.kpiType || inferKpiFacilityType(f.type || base?.type),
        lat: Number.isFinite(Number(f.lat)) ? Number(f.lat) : (base?.lat ?? stateCoords[0]),
        lng: Number.isFinite(Number(f.lng)) ? Number(f.lng) : (base?.lng ?? stateCoords[1]),
        builtIn: !!base?.builtIn
      });
    }
  });
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function isPrimaryCareType(type) {
  return type === "Health Clinic (KK)" || type === "Dental Clinic (KP)";
}

export const IR_DATA = {
  DEPARTMENTS: [
    { key: "medical", label: "Medical" },
    { key: "og", label: "O&G" },
    { key: "oncology", label: "Oncology" },
    { key: "surgical", label: "Surgical" },
    { key: "pharmacy", label: "Pharmacy" },
    { key: "geriatric", label: "Geriatric" },
    { key: "ortho", label: "Orthopaedic" },
    { key: "radiology", label: "Radiology & Imaging" },
    { key: "rehab", label: "Rehabilitation" },
    { key: "paediatric", label: "Paediatric" },
    { key: "ae", label: "A&E" },
    { key: "icu", label: "ICU / CCU" },
    { key: "lab", label: "Laboratory" },
    { key: "psych", label: "Psychiatry" },
    { key: "others", label: "Others" }
  ],
  CATEGORIES: [
    { key: "i", num: "i.", label: "Wrong surgery/procedure — wrong site, side, or patient" },
    { key: "ii", num: "ii.", label: "Unintended retained foreign body in patient after an operation/procedure" },
    { key: "iii", num: "iii.", label: "Error in transfusion of blood/blood products" },
    { key: "iv", num: "iv.", label: "Medication error (also report via MERS)" },
    { key: "v", num: "v.", label: "Patient fall in the facility" },
    { key: "vi", num: "vi.", label: "Obstetric related incidents" },
    { key: "vii", num: "vii.", label: "Adverse outcome of clinical procedure" },
    { key: "viii", num: "viii.", label: "Pre-hospital care and ambulance service related incident" },
    { key: "ix", num: "ix.", label: "Radiotherapy related incident" },
    { key: "x", num: "x.", label: "Patient suicide / attempted suicide" },
    { key: "xi", num: "xi.", label: "Patient discharged to wrong family members / next-of-kin" },
    { key: "xii", num: "xii.", label: "Assault / battery of patient" },
    { key: "xiii", num: "xiii.", label: "Unanticipated fire, flame, smoke, heat, or flashes in the facility" },
    { key: "xiv", num: "xiv.", label: "Other type of incident" }
  ],
  OUTCOMES: [
    { value: "None", label: "None", color: "#10b981" },
    { value: "Mild", label: "Mild", color: "#3b82f6" },
    { value: "Moderate", label: "Moderate", color: "#f59e0b" },
    { value: "Severe", label: "Severe", color: "#ef4444" },
    { value: "Death", label: "Death", color: "#991b1b" },
    { value: "Cannot be determined", label: "Undetermined", color: "#8b5cf6" }
  ],
  PATIENT_TYPES: ["Inpatient", "Day Care", "Outpatient", "A&E", "Others"],
  ETHNICITIES: [
    "Malay",
    "Chinese",
    "Indian",
    "Bumiputera Sabah",
    "Bumiputera Sarawak",
    "Orang Asli",
    "Others",
    "Unknown"
  ],
  IMMEDIATE_ACTIONS: [
    { key: "prescription", label: "Prescription slip issued" },
    { key: "monitor", label: "Monitor the trend first" },
    { key: "rca", label: "RCA initiated" },
    { key: "mirca", label: "MIRCA initiated" },
    { key: "other", label: "Other" }
  ],
  QM_ACTIONS: [
    { key: "actionPrescription", label: "Prescription slip" },
    { key: "actionMonitor", label: "Monitor trend first" },
    { key: "actionRCA", label: "RCA" },
    { key: "actionMIRCA", label: "MIRCA" }
  ],
  REPORTER_DESIGNATIONS: [
    "Nurse",
    "Specialist",
    "House Officer",
    "Pharmacist",
    "Medical Officer",
    "Assistant Medical Officer",
    "Others"
  ]
};

export const IR_PROGRAM_PRESETS = {
  "Public Health Programme": {
    departments: [
      { key: "opd", label: "Outpatient (OPD)" },
      { key: "mch", label: "Maternal & Child Health (MCH)" },
      { key: "immunization", label: "Immunization / Cold Chain" },
      { key: "emergency", label: "Clinic Emergency / Resuscitation" },
      { key: "lab", label: "Clinic Pathology / Lab" },
      { key: "pharmacy", label: "Clinic Pharmacy" },
      { key: "radiology", label: "Primary Care Imaging" },
      { key: "rehab", label: "Physiotherapy / OT" },
      { key: "cdc", label: "CDC / Vector / Outbreak Unit" },
      { key: "env", label: "Environmental Health (PKD)" },
      { key: "ambulance", label: "Pre-Hospital / Ambulance" },
      { key: "others", label: "Others" }
    ],
    categories: [
      { key: "i", num: "i.", label: "Wrong procedure / wrong patient identification in clinic" },
      { key: "ii", num: "ii.", label: "Vaccination / immunization error or cold-chain breach" },
      { key: "iii", num: "iii.", label: "Laboratory specimen mislabelling / delayed critical result" },
      { key: "iv", num: "iv.", label: "Medication prescribing or dispensing error (MERS)" },
      { key: "v", num: "v.", label: "Patient fall in clinic / waiting area" },
      { key: "vi", num: "vi.", label: "Antenatal / obstetric / postnatal safety incident" },
      { key: "vii", num: "vii.", label: "Adverse outcome of minor clinic procedure" },
      { key: "viii", num: "viii.", label: "Ambulance referral / inter-facility transfer delay or incident" },
      { key: "ix", num: "ix.", label: "Needle-stick / sharp injury / infection control breach" },
      { key: "x", num: "x.", label: "Patient self-harm / psychiatric crisis in clinic" },
      { key: "xi", num: "xi.", label: "Confidentiality / medical record mix-up" },
      { key: "xii", num: "xii.", label: "Assault / aggression towards patient or staff" },
      { key: "xiii", num: "xiii.", label: "Fire, equipment failure, or facility utility hazard" },
      { key: "xiv", num: "xiv.", label: "Other primary care / public health incident" }
    ],
    designations: [
      "Family Medicine Specialist (FMS)",
      "Medical Officer",
      "Assistant Medical Officer (PPP)",
      "Staff Nurse / Jururawat Kesihatan",
      "Community Nurse (JM)",
      "Pharmacist",
      "Assistant Environmental Health Officer (PPKP)",
      "Medical Lab Technologist (JTMP)",
      "Others"
    ],
    patientTypes: ["Outpatient", "MCH / Antenatal", "Home Visit", "Clinic Emergency", "Community Screening", "Others"]
  },
  "Oral Health Programme": {
    departments: [
      { key: "primary_dental", label: "Primary Dental Clinic (KP)" },
      { key: "omfs", label: "Oral & Maxillofacial Surgery" },
      { key: "paed_dental", label: "Paediatric Dentistry" },
      { key: "ortho_dental", label: "Orthodontics" },
      { key: "perio", label: "Periodontics" },
      { key: "restorative", label: "Restorative / Endodontics" },
      { key: "school_dental", label: "School Dental Service" },
      { key: "mobile_dental", label: "Mobile Dental Clinic" },
      { key: "cssd_dental", label: "Sterilization / Autoclave Room" },
      { key: "others", label: "Others" }
    ],
    categories: [
      { key: "i", num: "i.", label: "Wrong tooth extraction or wrong-site dental procedure" },
      { key: "ii", num: "ii.", label: "Accidental ingestion / aspiration of dental instrument or material" },
      { key: "iii", num: "iii.", label: "Soft tissue / chemical / thermal burn during dental treatment" },
      { key: "iv", num: "iv.", label: "Medication / local anaesthesia adverse event or overdose" },
      { key: "v", num: "v.", label: "Patient fall or syncope in dental clinic" },
      { key: "vi", num: "vi.", label: "Instrument fracture / retained root or foreign body" },
      { key: "vii", num: "vii.", label: "Post-extraction haemorrhage or procedure complication" },
      { key: "viii", num: "viii.", label: "Sterilization / autoclave failure or IPC breach" },
      { key: "ix", num: "ix.", label: "Dental radiograph / radiation safety incident" },
      { key: "xiv", num: "xiv.", label: "Other oral health safety incident" }
    ],
    designations: [
      "Dental Specialist",
      "Dental Officer (Pegawai Pergigian)",
      "Dental Therapist (Juruterapi Pergigian)",
      "Dental Technologist",
      "Dental Surgery Assistant (PPP)",
      "Others"
    ],
    patientTypes: ["Outpatient", "School Student", "Day Care", "Inpatient Referral", "Others"]
  },
  "Pharmaceutical Services Programme": {
    departments: [
      { key: "opd_pharm", label: "Outpatient Pharmacy" },
      { key: "ip_pharm", label: "Inpatient Pharmacy" },
      { key: "ward_pharm", label: "Clinical / Ward Pharmacy" },
      { key: "cdr", label: "CDR / Sterile IV Admixture" },
      { key: "tpn", label: "TPN / Galenic Production" },
      { key: "store", label: "Medical Store / Cold Chain" },
      { key: "enforcement", label: "Pharmacy Enforcement" },
      { key: "others", label: "Others" }
    ],
    categories: [
      { key: "iv", num: "iv.", label: "Medication error — Prescribing / Transcribing (MERS)" },
      { key: "i", num: "i.", label: "Medication error — Dispensing wrong drug / dose / patient" },
      { key: "ii", num: "ii.", label: "Medication error — Preparation / Compounding / CDR" },
      { key: "iii", num: "iii.", label: "Look-Alike Sound-Alike (LASA) / High-Alert Medication incident" },
      { key: "vii", num: "vii.", label: "Adverse Drug Reaction (ADR) / Product quality defect" },
      { key: "xiii", num: "xiii.", label: "Cold-chain excursion / controlled substance discrepancy" },
      { key: "xiv", num: "xiv.", label: "Other pharmaceutical safety incident" }
    ],
    designations: [
      "Pharmacist",
      "Provisionally Registered Pharmacist (PRP)",
      "Assistant Pharmacist (PPF)",
      "Medical Officer",
      "Nurse",
      "Others"
    ],
    patientTypes: ["Outpatient", "Inpatient", "Day Care", "Drive-Thru / VAS", "Others"]
  }
};

export const RCA_DATA = {
  CF_CATEGORIES: [
    {
      id: 1,
      name: "Management & Organisational Factor",
      short: "Mgmt & Org",
      color: "#8b5cf6",
      bg: "rgba(139,92,246,0.18)",
      items: [
        "Leadership and governance issue",
        "Organisational structure issue",
        "Objectives, policies and standard issue",
        "Resources constraints (human / financial)",
        "Inadequate safety culture / lack of priority in safety"
      ]
    },
    {
      id: 2,
      name: "Team Factor",
      short: "Team",
      color: "#38bdf8",
      bg: "rgba(56,189,248,0.18)",
      items: [
        "Written communication issue",
        "Verbal communication issue",
        "Unclear roles and responsibility",
        "Lack of supervision / monitoring",
        "Ineffective leadership and responsibility",
        "Problem in seeking help",
        "Staff or colleague response / support"
      ]
    },
    {
      id: 3,
      name: "Task & Technology Factor",
      short: "Task & Tech",
      color: "#10b981",
      bg: "rgba(16,185,129,0.18)",
      items: [
        "Availability and use of protocols / SOP / guidelines",
        "Availability and accuracy of health information",
        "Task design issue",
        "Information technology (malfunction, system design)",
        "Decision making aids",
        "Medication related issue (prescription, packaging, dosage)",
        "Radiotherapy related issue (miscalculation of dose)"
      ]
    },
    {
      id: 4,
      name: "Individual Staff Factor",
      short: "Ind. Staff",
      color: "#f59e0b",
      bg: "rgba(245,158,11,0.18)",
      items: [
        "Lack of knowledge / experience / skill",
        "Distraction",
        "Fatigue / stress",
        "Lapse of concentration",
        "Non-compliance to protocol / policy / SOP",
        "Personal issue",
        "Unsafe behaviour (assuming, not asking for clarification)",
        "Interpersonal issue"
      ]
    },
    {
      id: 5,
      name: "Work & Environmental Factor",
      short: "Work & Env",
      color: "#eab308",
      bg: "rgba(234,179,8,0.18)",
      items: [
        "Building and design related issues",
        "Physical environment issue (temperature, lighting, wet floor, storage)",
        "Noisy, busy surrounding",
        "Malfunction / failure / maintenance of equipment",
        "Cluttered / unsafe surrounding",
        "Inappropriate allocation of staff (not per workload / specialty)",
        "Heavy workload, inadequate break",
        "Service delivery — delay, missed, inappropriate"
      ]
    },
    {
      id: 6,
      name: "Patient Factor",
      short: "Patient",
      color: "#f43f5e",
      bg: "rgba(244,63,94,0.18)",
      items: [
        "Miscommunication between patient and staff",
        "Language barrier",
        "Non-compliance patient",
        "Social issue",
        "Patient-staff relationship issue",
        "Complexity of clinical condition",
        "Pre-existing comorbidities",
        "Known risk associated with treatment"
      ]
    },
    {
      id: 7,
      name: "External Factor",
      short: "External",
      color: "#94a3b8",
      bg: "rgba(148,163,184,0.18)",
      items: []
    }
  ],
  HIERARCHIES: ["Strong", "Intermediate", "Weak"],
  ACTION_STATUSES: ["Not started", "In progress", "Completed", "Overdue", "Cancelled"]
};

export const MDRO_DATA = {
  ORGANISMS: [
    "A. baumannii",
    "CRE",
    "ESBL : E. coli",
    "ESBL : Kleb Pneumo",
    "MRSA",
    "VRE",
    "Others"
  ],
  CORE_ORGANISMS: [
    "A. baumannii",
    "CRE",
    "ESBL : E. coli",
    "ESBL : Kleb Pneumo",
    "MRSA",
    "VRE"
  ],
  DEPARTMENTS: [
    "Anaest",
    "ICU",
    "Medical",
    "Nephro",
    "Oncology",
    "O&G",
    "Ortho",
    "Paed",
    "Surgical",
    "Urology",
    "Others"
  ],
  SPECIMENS: [
    "Blood",
    "BAL",
    "CSF",
    "PD fluid",
    "Rectal sw",
    "Sputum",
    "Tissue",
    "Tr.asp",
    "Urine",
    "Wound sw",
    "Others"
  ],
  ISOLATE_STATUSES: ["Infection", "Coloniser", "Contaminant"],
  INFECTION_TYPES: [
    "BSI",
    "HAP (VAP)",
    "HAP (non-VAP)",
    "Intra-abd",
    "SSI",
    "SSTI",
    "UTI",
    "Others",
    "NA"
  ],
  BSI_SOURCES: ["Primary", "Secondary"],
  HCAI_STATUSES: [
    "HA, Own Facility",
    "HA, other MOH Facility",
    "HA, non MOH Facility",
    "Not Healthcare Associated MDRO"
  ],
  ANTIBIOTIC_GROUPS: [
    "Aminoglycosides",
    "B-lactamase",
    "Carbapenems",
    "Cephalosporins",
    "Colistin",
    "Fluoroquinolones",
    "Glycopeptides",
    "Penicillins",
    "Others",
    "None"
  ],
  OUTCOMES: ["Alive", "Dead", "NA"],
  MONTHS: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
};

export const KPI_DATA = {
  PERIODS: ["1st Half", "Yearly"],
  PROGRAM_TYPES: ["HPIA", "CliSQi", "Public Health KPI", "Oral Health KPI", "Pharmacy KPI", "Food Safety KPI"],
  DISCIPLINES: [
    "HPIA",
    "HPIA-HRC",
    "HPIA-IKN",
    "HPIA-PDN",
    "HPIA-PSY",
    "HPIA-Satellite",
    "Anaesthesiology & Critical Care",
    "Breast and Endocrine Surgery",
    "Cardiology",
    "Cardiothoracic Anaesthesiology",
    "Cardiothoracic Surgery",
    "Clinical Radiology",
    "Colorectal Surgery",
    "Dermatology",
    "Emergency Medicine",
    "Endocrinology",
    "Forensic Pathology",
    "Gastroenterology & Hepatology",
    "General Paediatric",
    "General Surgery",
    "Genetic",
    "Geriatric",
    "Haematology",
    "Hepatobiliary Surgery",
    "Infectious Disease",
    "Internal Medicine",
    "Nephrology",
    "Neurology",
    "Neurosurgery",
    "Nuclear Medicine",
    "Obstetrics and Gynaecology",
    "Oncology",
    "Ophthalmology",
    "Orthopaedic",
    "Otorhinolaryngology",
    "Paediatric Cardiology",
    "Paediatric Surgery",
    "Palliative Medicine",
    "Pathology",
    "Plastic and Reconstructive Surgery",
    "Psychiatry",
    "Rehabilitation Medicine",
    "Respiratory",
    "Rheumatology",
    "Sports Medicine",
    "Transfusion Medicine",
    "Trauma Surgery",
    "Upper Gastrointestinal Surgery",
    "Urology",
    "Vascular Surgery",
    "Primary Care (KK)",
    "Family Health (MCH)",
    "Disease Control (CDC)",
    "Oral Health Primary",
    "Oral Specialist",
    "Pharmacy Practice",
    "Food Safety"
  ],
  SAMPLE_INDICATORS: [
    {
      code: "HPIA-01",
      programType: "HPIA",
      program: "Medical Programme",
      discipline: "HPIA",
      title: "Percentage of patients with waiting time ≤ 60 minutes to see doctor at Outpatient Department",
      standard: "≥ 90%",
      numLabel: "Patients seen within 60 minutes",
      denLabel: "Total outpatient attendances sampled",
      formula: "(N/D)*100",
      target: "90",
      perfDirection: "Higher",
      xMin: 0,
      xMax: 100,
      indexCap: "Yes",
      status: "Active",
      description: "Monitors timely clinical consultation access across MoH hospitals."
    },
    {
      code: "HPIA-08",
      programType: "HPIA",
      program: "Medical Programme",
      discipline: "HPIA",
      title: "Percentage of unplanned readmission to ward within 48 hours of discharge",
      standard: "≤ 2.0%",
      numLabel: "Unplanned readmissions within 48 hours",
      denLabel: "Total inpatient discharges",
      formula: "(N/D)*100",
      target: "2",
      perfDirection: "Lower",
      xMin: 0,
      xMax: 10,
      indexCap: "Yes",
      status: "Active",
      description: "Tracks premature discharge or unresolved acute clinical conditions."
    },
    {
      code: "HPIA-14",
      programType: "HPIA",
      program: "Medical Programme",
      discipline: "HPIA",
      title: "Average length of stay / turnaround target (Split BOR Target Example)",
      standard: "≤ 360 min (High BOR) / ≤ 240 min (Standard)",
      numLabel: "Total cumulative minutes",
      denLabel: "Total cases evaluated",
      formula: "N/D",
      target: "360 | 240",
      perfDirection: "Lower",
      xMin: 0,
      xMax: 600,
      indexCap: "Yes",
      status: "Active",
      description: "Demonstrates split-target selection where facilities pick their applicable benchmark."
    },
    {
      code: "CLISQI-ED01",
      programType: "CliSQi",
      program: "Medical Programme",
      discipline: "Emergency Medicine",
      title: "Percentage of Red Zone cases seen immediately upon arrival",
      standard: "≥ 95%",
      numLabel: "Red Zone cases seen immediately",
      denLabel: "Total Red Zone attendances",
      formula: "(N/D)*100",
      target: "95",
      perfDirection: "Higher",
      xMin: 0,
      xMax: 100,
      indexCap: "Yes",
      status: "Active",
      description: "Core Emergency Medicine resuscitation responsiveness indicator."
    },
    {
      code: "CLISQI-SURG01",
      programType: "CliSQi",
      program: "Medical Programme",
      discipline: "General Surgery",
      title: "Surgical Site Infection (SSI) rate following clean elective surgery",
      standard: "≤ 2.0%",
      numLabel: "Clean elective surgery SSI cases",
      denLabel: "Total clean elective surgeries",
      formula: "(N/D)*100",
      target: "2",
      perfDirection: "Lower",
      xMin: 0,
      xMax: 10,
      indexCap: "Yes",
      status: "Active",
      description: "Monitors perioperative infection prevention compliance."
    }
  ]
};

export const WOUNDCARE_DATA = {
  VISIT_STATUSES: ["Kes Baru", "Kes Ulangan"],
  PATIENT_TYPES: ["Outpatient", "Inpatient"],
  DIABETIC_STATUSES: ["Yes", "No", "Unknown"],
  DISCIPLINES: [
    "Orthopaedic",
    "Surgical",
    "Medical",
    "O&G",
    "Paediatric",
    "Plastic & Reconstructive",
    "Vascular Surgery",
    "Emergency Medicine",
    "Primary Care (KK)",
    "Wound Care Unit",
    "Others"
  ],
  WOUND_TYPES: [
    "Diabetic Foot Ulcer (DFU)",
    "Pressure Injury (PI)",
    "Venous Leg Ulcer (VLU)",
    "Arterial Ulcer",
    "Surgical Site Wound",
    "Traumatic Wound",
    "Burn Wound",
    "Malignant Wound",
    "Cellulitis / Abscess",
    "Others"
  ],
  GENERAL_SITES: [
    "Foot / Toes",
    "Ankle / Lower Leg",
    "Thigh / Knee",
    "Sacrum / Buttock",
    "Abdomen / Chest",
    "Back / Flank",
    "Upper Limb / Hand",
    "Head / Neck",
    "Perineum",
    "Others"
  ],
  DURATIONS: ["<1 WEEK", "1-2 WEEKS", "2-4 WEEKS", "4-8 WEEKS", "8-20 WEEKS", ">20 WEEKS"],
  SOLUTIONS_MODERN: [
    "Super-Oxidised Solution (Dermacyn/Microdacyn)",
    "PHMB (Prontosan)",
    "Octenidine (Octenilin)",
    "Hypochlorous Acid (HOCl)",
    "Others"
  ],
  SOLUTIONS_CONVENTIONAL: [
    "Normal Saline 0.9%",
    "Povidone Iodine",
    "Chlorhexidine",
    "Potassium Permanganate",
    "Hydrogen Peroxide",
    "Others"
  ],
  DRESSINGS_MODERN: [
    "Hydrofiber (Aquacel / Aquacel Ag)",
    "Foam Dressing (Allevyn / Mepilex)",
    "Hydrocolloid (Duoderm)",
    "Alginate (Kaltostat)",
    "Hydrogel (Intrasite)",
    "Silver Dressing (Acticoat / Urgotul Ag)",
    "Collagen Dressing",
    "NPWT (VAC)",
    "Honey Dressing",
    "Silicone Contact Layer",
    "Others"
  ],
  DRESSINGS_CONVENTIONAL: [
    "Gauze & Gamgee",
    "Paraffin Gauze (Bactigras / Jelonet)",
    "Eusol Dressing",
    "Dry Dressing",
    "Melolin / Primapore",
    "Others"
  ],
  OUTCOMES: ["Active", "Healed", "Amputation", "Died", "Defaulted"]
};

export const DEFAULT_FLAG_RULES = [
  {
    id: "rule-ir-severe",
    name: "Mandatory RCA² (Severe / Death IR)",
    module: "IR",
    program: "ALL",
    priority: 1,
    active: true,
    conditions: {
      logic: "OR",
      rules: [
        { field: "outcome", operator: "equals", value: "Severe" },
        { field: "outcome", operator: "equals", value: "Death" }
      ]
    }
  },
  {
    id: "rule-mdro-cre-vre",
    name: "High-Alert MDRO (CRE / VRE)",
    module: "MDRO",
    program: "Medical Programme",
    priority: 2,
    active: true,
    conditions: {
      logic: "OR",
      rules: [
        { field: "organism", operator: "equals", value: "CRE" },
        { field: "organism", operator: "equals", value: "VRE" }
      ]
    }
  },
  {
    id: "rule-mdro-habsi",
    name: "HA-MDRO Bloodstream Infection (BSI)",
    module: "MDRO",
    program: "Medical Programme",
    priority: 3,
    active: true,
    conditions: {
      logic: "AND",
      rules: [
        { field: "infectionType", operator: "equals", value: "BSI" },
        { field: "hcai", operator: "contains", value: "HA" }
      ]
    }
  },
  {
    id: "rule-wound-critical",
    name: "Woundcare Critical Outcome (Amputation / Death)",
    module: "WOUNDCARE",
    program: "ALL",
    priority: 4,
    active: true,
    conditions: {
      logic: "OR",
      rules: [
        { field: "outcome", operator: "equals", value: "Amputation" },
        { field: "outcome", operator: "equals", value: "Died" }
      ]
    }
  }
];

export function getDefaultTaxonomy(moduleKey, program = "Medical Programme") {
  if (moduleKey === "IR") {
    const preset = IR_PROGRAM_PRESETS[program];
    return {
      moduleKey: "IR",
      program,
      lists: {
        departments: (preset?.departments || IR_DATA.DEPARTMENTS).map((d) => ({ ...d, active: true })),
        categories: (preset?.categories || IR_DATA.CATEGORIES).map((c) => ({ ...c, active: true })),
        designations: (preset?.designations || IR_DATA.REPORTER_DESIGNATIONS).map((label) => ({ key: label, label, active: true })),
        patientTypes: (preset?.patientTypes || IR_DATA.PATIENT_TYPES).map((label) => ({ key: label, label, active: true })),
        immediateActions: IR_DATA.IMMEDIATE_ACTIONS.map((a) => ({ ...a, active: true })),
        ethnicities: IR_DATA.ETHNICITIES.map((label) => ({ key: label, label, active: true }))
      },
      extraFields: []
    };
  }
  if (moduleKey === "RCA") {
    return {
      moduleKey: "RCA",
      program,
      lists: {
        categories: RCA_DATA.CF_CATEGORIES.map((c) => ({
          id: c.id,
          name: c.name,
          short: c.short,
          color: c.color,
          bg: c.bg,
          items: c.items.map((label) => ({ label, active: true }))
        }))
      },
      extraFields: []
    };
  }
  if (moduleKey === "MDRO") {
    return {
      moduleKey: "MDRO",
      program,
      lists: {
        organisms: MDRO_DATA.ORGANISMS.map((label) => ({ key: label, label, active: true, protected: MDRO_DATA.CORE_ORGANISMS.includes(label) })),
        departments: MDRO_DATA.DEPARTMENTS.map((label) => ({ key: label, label, active: true })),
        specimens: MDRO_DATA.SPECIMENS.map((label) => ({ key: label, label, active: true, protected: label === "Blood" })),
        infectionTypes: MDRO_DATA.INFECTION_TYPES.map((label) => ({ key: label, label, active: true, protected: label === "BSI" })),
        hcaiStatuses: MDRO_DATA.HCAI_STATUSES.map((label) => ({ key: label, label, active: true, protected: true })),
        antibioticGroups: MDRO_DATA.ANTIBIOTIC_GROUPS.map((label) => ({ key: label, label, active: true }))
      },
      extraFields: []
    };
  }
  if (moduleKey === "WOUNDCARE") {
    return {
      moduleKey: "WOUNDCARE",
      program,
      lists: {
        disciplines: WOUNDCARE_DATA.DISCIPLINES.map((label) => ({ key: label, label, active: true })),
        woundTypes: WOUNDCARE_DATA.WOUND_TYPES.map((label) => ({ key: label, label, active: true })),
        generalSites: WOUNDCARE_DATA.GENERAL_SITES.map((label) => ({ key: label, label, active: true })),
        durations: WOUNDCARE_DATA.DURATIONS.map((label) => ({ key: label, label, active: true })),
        solutionsModern: WOUNDCARE_DATA.SOLUTIONS_MODERN.map((label) => ({ key: label, label, active: true })),
        solutionsConventional: WOUNDCARE_DATA.SOLUTIONS_CONVENTIONAL.map((label) => ({ key: label, label, active: true })),
        dressingsModern: WOUNDCARE_DATA.DRESSINGS_MODERN.map((label) => ({ key: label, label, active: true })),
        dressingsConventional: WOUNDCARE_DATA.DRESSINGS_CONVENTIONAL.map((label) => ({ key: label, label, active: true }))
      },
      extraFields: []
    };
  }
  if (moduleKey === "KPI") {
    return {
      moduleKey: "KPI",
      program,
      lists: {
        disciplines: KPI_DATA.DISCIPLINES.map((label) => ({ key: label, label, active: true })),
        programTypes: KPI_DATA.PROGRAM_TYPES.map((label) => ({ key: label, label, active: true }))
      },
      extraFields: []
    };
  }
  return { moduleKey, program, lists: {}, extraFields: [] };
}

export const CLINICAL_SERVICES = [
  "Dermatologi (Dermatology)",
  "Endokrinologi (Endocrinology)",
  "Endodontik (Endodontics)",
  "Epidemiologi Penyakit Tidak Berjangkit (Non-Communicable Disease Epidemiology)",
  "Gastroenterologi & Hepatologi (Gastroenterology & Hepatology)",
  "Genetik Klinikal (Clinical Genetics)",
  "Geriatrik (Geriatric)",
  "Hematologi (Haematology)",
  "Jabatan Kecemasan & Trauma (Emergency Medicine)",
  "Kardiologi (Cardiology)",
  "Kardiologi Pediatrik (Paediatric Cardiology)",
  "Kecemasan Pediatrik (Paediatric Emergency Medicine)",
  "Kesihatan Awam Pergigian (Dental Public Health)",
  "Nefrologi (Nephrology)",
  "Neonatologi (Neonatology)",
  "Neurologi (Neurology)",
  "Neuroketidakupayaan & Pemulihan Pediatrik (Paediatric Neuro-disability & Rehabilitation)",
  "Odontologi Forensik (Forensic Odontology)",
  "Onkologi (Oncology)",
  "Ortodontik (Orthodontics)",
  "Pediatrik (Paediatric)",
  "Penyakit Berjangkit (Infectious Disease)",
  "Pergigian Keperluan Khas (Special Care Dentistry)",
  "Pergigian Pediatrik (Paediatric Dentistry)",
  "Pergigian Restoratif (Restorative Dentistry)",
  "Periodontologi (Periodontology)",
  "Perubatan Am (General Medicine)",
  "Perubatan Dalaman Akut (Acute Internal Medicine)",
  "Perubatan Forensik (Forensic Medicine)",
  "Perubatan Ibu & Janin (Maternal Fetal Medicine)",
  "Perubatan Keluarga (Family Medicine)",
  "Perubatan Nuklear (Nuclear Medicine)",
  "Perubatan Paliatif (Palliative Medicine)",
  "Perubatan Pemulihan (Rehabilitation Medicine)",
  "Perubatan Remaja (Adolescent Medicine)",
  "Perubatan Reproduktif (Reproductive Medicine)",
  "Perubatan Respiratori (Respiratory Medicine)",
  "Perubatan Sukan (Sports Medicine)",
  "Prostodontik (Prosthodontics)",
  "Psikiatri (Psychiatry)",
  "Radioterapi (Radiotherapy)",
  "Reumatologi (Rheumatology)",
  "Teranostik (Theranostics)",
  "Neurosurgeri (Neurosurgery)",
  "Obstetrik & Ginekologi (Obstetrics & Gynaecology)",
  "Oftalmologi (Ophthalmology)",
  "Onkologi Ginekologi (Gynae-Oncology)",
  "Ortopedik (Orthopaedics)",
  "Otorinolaringologi (Otorhinolaryngology)",
  "Pembedahan Am (General Surgery)",
  "Pembedahan Gastrointestinal Atas (Upper GI Surgery)",
  "Pembedahan Hepatobiliari (Hepatobiliary Surgery)",
  "Pembedahan Kardiotorasik (Cardiothoracic Surgery)",
  "Pembedahan Kolorektal (Colorectal Surgery)",
  "Pembedahan Luka Terbakar & Trauma (Burn & Trauma Surgery)",
  "Pembedahan Onkologi Pediatrik (Paediatric Surgical Oncology)",
  "Pembedahan Oral & Maksilofasial (Oral and Maxillofacial Surgery)",
  "Pembedahan Payudara & Endokrin (Breast & Endocrine Surgery)",
  "Pembedahan Pediatrik (Paediatric Surgery)",
  "Pembedahan Plastik & Rekonstruktif (Plastic & Reconstructive Surgery)",
  "Pembedahan Trauma (Trauma Surgery)",
  "Pembedahan Trauma Kraniomaksilofasial & Tulang (Craniomaxillofacial Trauma and Bone Surgery)",
  "Pembedahan Tulang Belakang (Spine Surgery)",
  "Pembedahan Vaskular (Vascular Surgery)",
  "Trauma Muskuloskeletal Lanjutan (Advanced Musculoskeletal Trauma)",
  "Uroginekologi (Uro-gynaecology)",
  "Urologi (Urology)",
  "Urologi Rekonstruktif Pediatrik (Paediatric Reconstructive Urology)",
  "Anestesia Jantung (Cardiac Anaesthesia)",
  "Anestesia Vaskular (Vascular Anaesthesia)",
  "Anestesiologi (Anaesthesiology)",
  "Jabatan Dietetik & Sajian (Dietetics & Food Services Department)",
  "Jabatan Farmasi (Pharmacy Department)",
  "Jabatan Kerja Sosial Perubatan (Medical Social Work Department)",
  "Jabatan Pesakit Luar (Outpatient Department)",
  "Jabatan Radiologi (Radiology)",
  "Jabatan Rekod Perubatan (Medical Records Department)",
  "Kesihatan Pekerjaan (Occupational Health)",
  "Kesihatan Persekitaran (Environmental Health)",
  "Mikrobiologi Perubatan (Medical Microbiology)",
  "Patologi (Pathology)",
  "Patologi Anatomi (Anatomical Pathology)",
  "Patologi Forensik (Forensic Pathology)",
  "Patologi Genetik (Genetic Pathology)",
  "Patologi Kimia (Chemical Pathology)",
  "Perkhidmatan Kesihatan Bersekutu (Allied Health Services)",
  "Perkhidmatan Pesakit Bayar Penuh (Full Paying Patient)",
  "Perubatan Transfusi (Transfusion Medicine)",
  "Pusat Anggota Palsu (Artificial Limb Centre)",
  "Radiologi Intervensi (Interventional Radiology)",
  "Radiologi Jantung (Cardiac Radiology)",
  "Radiologi Oral & Maksilofasial (Oral and Maxillofacial Radiology)",
  "Radiologi Payudara (Breast Radiology)",
  "Radiologi Pediatrik (Paediatric Radiology)",
  "Tabung Darah (Blood Bank)",
  "Unit Bekalan Steril Berpusat (Central Sterile Supply Department)",
  "Unit Casemix (Casemix Unit)",
  "Unit Fisioterapi (Physiotherapy Unit)",
  "Unit Hemodialisis (Hemodialysis Unit)",
  "Unit Kawalan Infeksi (Infection Control Unit)",
  "Unit Kejuruteraan (Engineering Unit)",
  "Unit Kejururawatan (Nursing Unit)",
  "Unit Keselamatan & Kesihatan Pekerjaan (Occupational Safety & Health Unit)",
  "Unit Kesihatan Awam (Public Health Unit)",
  "Unit Kewangan & Hasil (Finance & Revenue Unit)",
  "Unit Medikolegal (Medicolegal Unit)",
  "Unit Pendidikan Kesihatan (Health Education Unit)",
  "Unit Pendidikan Perubatan Berterusan (Continuous Medical Education Unit)",
  "Unit Pengurusan Kualiti (Quality Management Unit)",
  "Unit Penjagaan Luka (Wound Care Unit)",
  "Unit Penolong Pegawai Perubatan (Assistant Medical Officer Unit)",
  "Unit Pentadbiran & Pembangunan (Administration & Development Unit)",
  "Unit Perhubungan Awam (Public Relations Unit)",
  "Unit Perolehan & Aset (Procurement & Asset Unit)",
  "Unit Psikologi & Kaunseling (Psychology & Counselling Unit)",
  "Unit Rawatan Harian (Daycare Unit)",
  "Unit Sumber Manusia (Human Resources Unit)",
  "Unit Teknologi Maklumat (Information Technology Unit)",
  "Unit Terapi Carakerja (Occupational Therapy Unit)",
  "Lain-lain (Others)"
];
