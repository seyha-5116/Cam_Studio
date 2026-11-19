"""Demo content used by the local pipeline.

The pipeline is fully wired to the same interfaces a production model would
use. When no external model is configured the stages fall back to this
carefully authored bilingual scene so the whole product remains usable.
"""
from __future__ import annotations

STAGES: list[dict] = [
    {"key": "ingest", "label": "នាំចូលវីដេអូ", "label_en": "Ingest", "weight": 5},
    {"key": "separate", "label": "ញែកសំឡេង", "label_en": "Separate audio", "weight": 8},
    {"key": "stt", "label": "ស្តាប់ភាសាចិន", "label_en": "Speech to text", "weight": 16},
    {"key": "diarize", "label": "ញែកតួអង្គ", "label_en": "Diarization", "weight": 8},
    {"key": "translate", "label": "បកប្រែជាខ្មែរ", "label_en": "Translate", "weight": 14},
    {"key": "refine", "label": "កែសម្រួលភាសា", "label_en": "Refine", "weight": 12},
    {"key": "verify", "label": "ផ្ទៀងផ្ទាត់អត្ថន័យ", "label_en": "Verify meaning", "weight": 6},
    {"key": "tts", "label": "បង្កើតសំឡេង", "label_en": "Voice synthesis", "weight": 18},
    {"key": "style", "label": "កែសំឡេង", "label_en": "Voice styling", "weight": 5},
    {"key": "timing", "label": "ផ្គូផ្គងពេលវេលា", "label_en": "Timing", "weight": 6},
    {"key": "render", "label": "បង្កើតឯកសារ", "label_en": "Render", "weight": 6},
]

# A short, natural dialogue scene. `spk` maps to a diarized character.
SCRIPT: list[dict] = [
    {"spk": "A", "zh": "你好，好久不见。", "km": "សួស្តី យូរហើយមិនបានជួបគ្នា។"},
    {"spk": "B", "zh": "你最近过得怎么样？", "km": "ពេលថ្មីៗនេះឯងសុខសប្បាយយ៉ាងណា?"},
    {"spk": "A", "zh": "我很忙，但是一切都好。", "km": "ខ្ញុំរវល់ណាស់ ប៉ុន្តែអ្វីៗគឺល្អទាំងអស់។"},
    {"spk": "B", "zh": "听说你换了工作？", "km": "ឮថាឯងប្តូរការងារហើយមែនទេ?"},
    {"spk": "A", "zh": "对，我现在在一家新公司。", "km": "ត្រូវហើយ ឥឡូវខ្ញុំនៅក្រុមហ៊ុនថ្មីមួយ។"},
    {"spk": "B", "zh": "那真是太好了！", "km": "ពិតជាអស្ចារ្យណាស់!"},
    {"spk": "B", "zh": "你呢？还在原来的地方吗？", "km": "ចុះឯងវិញ? នៅកន្លែងដើមនៅឡើយទេ?"},
    {"spk": "A", "zh": "是的，我还没走。", "km": "អើ ខ្ញុំមិនទាន់ចេញទេ។"},
    {"spk": "A", "zh": "今天晚上有空吗？", "km": "ល្ងាចនេះឯងទំនេរទេ?"},
    {"spk": "B", "zh": "当然，我们一起吃饭吧。", "km": "ពិតជាទំនេរ យើងទៅញ៉ាំបាយជាមួយគ្នាទៅ។"},
    {"spk": "B", "zh": "好主意！去哪里？", "km": "គំនិតល្អណាស់! ទៅឯណា?"},
    {"spk": "A", "zh": "我知道一家很好的餐厅。", "km": "ខ្ញុំស្គាល់ភោជនីយដ្ឋានមួយដែលល្អណាស់។"},
    {"spk": "B", "zh": "那就这么定了。", "km": "អញ្ចឹងសម្រេចតាមនេះទៅ។"},
    {"spk": "A", "zh": "晚上七点见！", "km": "ជួបគ្នាម៉ោងប្រាំពីរល្ងាច!"},
]

SPEAKER_TEMPLATES: dict[str, dict] = {
    "A": {
        "label": "តួឯកប្រុស",
        "gender": "male",
        "age_group": "young",
        "preset": "youth",
        "voice": "km-KH-PisethNeural",
        "color": "#34d399",
    },
    "B": {
        "label": "តួឯកស្រី",
        "gender": "female",
        "age_group": "young",
        "preset": "youth",
        "voice": "km-KH-SreymomNeural",
        "color": "#22d3ee",
    },
    "C": {
        "label": "តួរង",
        "gender": "male",
        "age_group": "adult",
        "preset": "adult",
        "voice": "km-KH-PisethNeural",
        "color": "#fbbf24",
    },
}

VOICES = [
    {"id": "km-KH-PisethNeural", "name": "Piseth", "gender": "male", "tone": "ក្មេងប្រុស / យុវជន"},
    {"id": "km-KH-SreymomNeural", "name": "Sreymom", "gender": "female", "tone": "ក្មេងស្រី / យុវនារី"},
]

PRESETS = [
    {"id": "child", "label": "កុមារ", "label_en": "Child", "rate": "+8%", "pitch": "+25Hz"},
    {"id": "youth", "label": "យុវវ័យ", "label_en": "Youth", "rate": "+3%", "pitch": "+5Hz"},
    {"id": "adult", "label": "ពេញវ័យ", "label_en": "Adult", "rate": "+0%", "pitch": "+0Hz"},
    {"id": "elder", "label": "មនុស្សចាស់", "label_en": "Elder", "rate": "-6%", "pitch": "-12Hz"},
]

STYLE_PRESETS = [
    {"id": "drama", "label": "រឿងភាគ", "label_en": "Drama"},
    {"id": "short_drama", "label": "រឿងខ្លី/ស្នេហា", "label_en": "Short drama / romance"},
    {"id": "comedy", "label": "កំប្លែង", "label_en": "Comedy"},
    {"id": "news", "label": "ព័ត៌មាន", "label_en": "News"},
    {"id": "education", "label": "អប់រំ", "label_en": "Education"},
    {"id": "default", "label": "ធម្មតា", "label_en": "General"},
]

LANGUAGES = [
    {"id": "auto", "label": "អូតូ", "label_en": "Auto detect", "short": "AUTO"},
    {"id": "zh", "label": "ចិនកណ្តាល", "label_en": "Mandarin", "short": "ZH"},
    {"id": "yue", "label": "កាន់តូនីស", "label_en": "Cantonese", "short": "YUE"},
    {"id": "en", "label": "អង់គ្លេស", "label_en": "English", "short": "EN"},
]

REFINE_MODES = [
    {"id": "natural", "label": "ធម្មជាតិ", "label_en": "Natural", "desc": "សម្រួលឱ្យស្តាប់ដូចជនជាតិខ្មែរនិយាយ"},
    {"id": "short", "label": "ខ្លីខ្លឹម", "label_en": "Concise", "desc": "កាត់បន្ថយពាក្យឱ្យត្រូវនឹងពេលវេលា"},
    {"id": "emotional", "label": "អារម្មណ៍", "label_en": "Emotional", "desc": "បន្ថែមទឹកដមអារម្មណ៍តាមរចនាប័ទ្ម"},
    {"id": "formal", "label": "ផ្លូវការ", "label_en": "Formal", "desc": "ប្រើពាក្យសុភាព សម្រាប់ព័ត៌មាន ឬអប់រំ"},
]

DEFAULT_GLOSSARY = [
    {"term": "公司", "translation": "ក្រុមហ៊ុន"},
    {"term": "餐厅", "translation": "ភោជនីយដ្ឋាន"},
]
