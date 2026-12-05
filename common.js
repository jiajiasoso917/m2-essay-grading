// ---- M2 Essay Grading: shared settings ----
// Same Supabase project as the WW3000 word quizzes (ww3000-quiz, org "M2 word quiz").
// anon key is the public client key (same one embedded in the quiz pages).
const SUPABASE_URL = "https://eevflnkhcramoqaxvooo.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVldmZsbmtoY3JhbW9xYXh2b29vIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYzMjA0NzEsImV4cCI6MjExMTg5NjQ3MX0.T5_9D7rtUAmsTPzGbrZ7VSXoavaPHI2YyvEx_VRhzQY";
const TEACHER_PASSWORD = "466593";
const GRADE_FUNCTION_URL = SUPABASE_URL + "/functions/v1/grade-essay";
const MIN_WORDS = 1000; // 格格的要求：作文不少于 1000 词

function sbHeaders() {
  return {
    'apikey': SUPABASE_ANON_KEY,
    'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
    'Content-Type': 'application/json'
  };
}

// Word count: English words (whitespace-separated) + CJK characters.
function countWords(text) {
  if (!text) return 0;
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const noCjk = text.replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ');
  const words = noCjk.trim().split(/\s+/).filter(Boolean).length;
  return cjk + words;
}

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
