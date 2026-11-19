import type { Meta } from "./types";

export const FALLBACK_META: Meta = {
  languages: [
    { id: "zh", label: "中文 (Mandarin)", short: "ZH" },
    { id: "yue", label: "粤语 (Cantonese)", short: "YUE" },
    { id: "auto", label: "ស្វ័យប្រវត្តិ (Auto)", short: "AUTO" },
  ],
  styles: [
    { id: "drama", label: "រឿងភាគ", label_en: "Drama" },
    { id: "comedy", label: "កំប្លែង", label_en: "Comedy" },
    { id: "news", label: "ព័ត៌មាន", label_en: "News" },
    { id: "education", label: "អប់រំ", label_en: "Education" },
    { id: "default", label: "ធម្មតា", label_en: "General" },
  ],
  presets: [
    { id: "child", label: "កុមារ", label_en: "Child" },
    { id: "youth", label: "យុវវ័យ", label_en: "Youth" },
    { id: "adult", label: "ពេញវ័យ", label_en: "Adult" },
    { id: "elder", label: "មនុស្សចាស់", label_en: "Elder" },
  ],
  voices: [
    { id: "km-KH-PisethNeural", name: "Piseth", gender: "male", tone: "យុវជន" },
    { id: "km-KH-SreymomNeural", name: "Sreymom", gender: "female", tone: "យុវនារី" },
  ],
  refine_modes: [
    { id: "natural", label: "ធម្មជាតិ", label_en: "Natural", desc: "សម្រួលឱ្យស្តាប់ដូចជនជាតិខ្មែរនិយាយ" },
    { id: "short", label: "ខ្លីខ្លឹម", label_en: "Concise", desc: "កាត់បន្ថយពាក្យឱ្យត្រូវនឹងពេលវេលា" },
    { id: "emotional", label: "អារម្មណ៍", label_en: "Emotional", desc: "បន្ថែមទឹកដមអារម្មណ៍តាមរចនាប័ទ្ម" },
    { id: "formal", label: "ផ្លូវការ", label_en: "Formal", desc: "ប្រើពាក្យសុភាព សម្រាប់ព័ត៌មាន ឬអប់រំ" },
  ],
  stages: [
    { key: "ingest", label: "នាំចូលវីដេអូ", label_en: "Ingest", weight: 5 },
    { key: "separate", label: "ញែកសំឡេង", label_en: "Separate audio", weight: 8 },
    { key: "stt", label: "ស្តាប់ភាសាចិន", label_en: "Speech to text", weight: 16 },
    { key: "diarize", label: "ញែកតួអង្គ", label_en: "Diarization", weight: 8 },
    { key: "translate", label: "បកប្រែជាខ្មែរ", label_en: "Translate", weight: 14 },
    { key: "refine", label: "កែសម្រួលភាសា", label_en: "Refine", weight: 14 },
    { key: "tts", label: "បង្កើតសំឡេង", label_en: "Voice synthesis", weight: 18 },
    { key: "style", label: "កែសំឡេង", label_en: "Voice styling", weight: 5 },
    { key: "timing", label: "ផ្គូផ្គងពេលវេលា", label_en: "Timing", weight: 6 },
    { key: "render", label: "បង្កើតឯកសារ", label_en: "Render", weight: 6 },
  ],
};
