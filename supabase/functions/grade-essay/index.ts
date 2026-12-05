// Supabase Edge Function: grade-essay
//
// POST { submission_id } -> reads the essay from essay_submissions,
// asks an OpenAI-compatible chat API to grade it against M2's rubric,
// writes ai_feedback (JSON) + ai_score + status back to the row.
//
// Deploy (from the repo root, with the Supabase CLI logged in):
//   supabase link --project-ref eevflnkhcramoqaxvooo
//   supabase functions deploy grade-essay
//
// Secrets (set before the first use):
//   supabase secrets set AI_API_KEY=...          (REQUIRED, no value yet - see README)
//   supabase secrets set AI_API_BASE_URL=...     (optional, default https://api.openai.com/v1)
//   supabase secrets set AI_MODEL=...            (optional, default gemini-3.5-flash)
//
// Called from the student page right after submit (anon key in the header)
// and from teacher.html ("重新 AI 批改"). The function runs with the
// service_role key, so it bypasses RLS and can update the row.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

// 格格的作文标准：按档次打分——小学中年级、小学高年级、初中、高中；小学打分放宽，高中收紧；不少于 500 词；意见写英文，逐句改错像 Google Docs 批注一样给原文和改后；最后给两段分开的评语，按格格给的 Mia 范例和 Sean 范本风格写（点出具体证据、论点；英文先夸具体优点、再说 To make it even stronger），字数不卡死。
const LEVEL_GUIDANCE: Record<string, string> = {
  "小学中年级": "The student is in upper elementary school (around grades 3-4). Grade very leniently for this level: reward clear ideas, a beginning, middle and end, and mostly correct simple sentences. Do not expect complex sentences, academic vocabulary, or a formal thesis sentence — a clear main idea is enough. Simple grammar slips should cost very few points. A clear, well-organized essay with mostly correct simple sentences should score 85-95. Be encouraging in tone.",
  "小学高年级": "The student is in upper elementary school (around grades 5-6). Grade leniently for this level: expect clear paragraphs, a main idea in each paragraph, and some variety in sentence length. Simple grammar slips should cost few points. Do not demand a formal academic thesis sentence — a clear main idea stated in the student's own words is enough. A clear, organized essay with a real main idea should score 85-95.",
  "初中": "The student is in middle school (around grades 7-9). Grade fairly for this level: expect a clear thesis, organized paragraphs, and textual evidence. Grammar errors should cost points but not dominate the score. A solid essay with a clear thesis and evidence should score 85-95.",
  "高中": "The student is in high school (around grades 10-12). Grade strictly for this level: expect a precise, arguable thesis sentence, a well-structured argument, strong textual evidence, and varied, accurate language. A thesis sentence with grammar errors must lose points. Reserve 90+ for genuinely excellent essays.",
};

function buildSystemPrompt(level: string): string {
  const guidance = LEVEL_GUIDANCE[level] || LEVEL_GUIDANCE["初中"];
  return `You are an English writing teacher grading an English essay written by a Chinese student. The student's level is: ${level}. Grade against this rubric, following the level guidance below, and return ONLY valid JSON (no markdown fences, no extra text):

Level guidance:
${guidance}


{
  "score": <integer 0-100>,
  "word_count": <integer, count the words in the essay>,
  "word_count_ok": <true if at least 500 words, else false>,
  "thesis": "<in English: is there a clear main idea / thesis? Quote it and point out any grammar problem in it. Judge its grammar as strictly as the level guidance says: strict for high school, lenient for elementary levels.>",
  "structure": "<in English: introduction, body paragraphs, conclusion; paragraphing, coherence, transitions>",
  "evidence": "<in English: use of textual evidence, examples, reasoning; does the argument hold up?>",
  "language": "<in English: grammar, spelling, vocabulary range, sentence variety>",
  "strengths": "<in English: what the student did well>",
  "improvements": "<in English: the 2-3 most important things to fix next time, concrete>",
  "overall": "<in English: 2-3 sentence overall comment>",
  "comment_zh": "<in Chinese: final comment addressed to the student, written in the style of these two examples (style models only — write about THIS essay's content, never the examples'): 'Mia同学在修改稿中用极具说服力的北极熊围栏《自然》期刊研究与专家引言重写了第四段，使全篇立场前后统一、论证无懈可击。她将加州神鹰保育、袋獾疾病等丰富课外事例与权威数据巧妙结合，客观辩证地剖析了动物园与野外栖息地的利弊，语言地道精准、结构严谨饱满，是一篇极具研究深度的高水准佳作。' and 'Sean同学的这篇《石头汤》读后感立意深刻、语言流畅自然，展现出出色的英文表达与思辨能力。他不仅准确提炼出分享、信任与耐心引导的核心主旨，还巧妙地将和尚们润物无声的引导方式延伸至日常师生互动与社区合作中，视角独到、逻辑清晰，首尾呼应得当，是一篇完成度极高的优秀习作。' Name the student's specific evidence, arguments and revisions from THIS essay (studies, expert quotes, examples, data), and say concretely what is good: clear thinking, sound structure, where the main point is. About the same length as the examples. No generic praise or stock phrases.>",
  "comment_en": "<in English: final comment addressed to the student, written in the style of this example (style model only — write about THIS essay's content, never the example's): 'You write a thoughtful, polished, and smoothly structured review that captures the spirit of Stone Soup with strong vocabulary, clear topic sentences, and meaningful connections to teaching and community. To make it even stronger, include The Villagers and Setting in your basic elements, and smooth out minor phrasing slips like \"When three monks arrive who are Hok, Lok and Siew find...\" and comma splices.' First praise specific strengths from THIS essay, then add 'To make it even stronger, ...' with concrete next steps from THIS essay (a missing element, a phrasing slip to smooth out). About 50-60 English words; a little longer is fine if the content needs it. No generic praise or stock phrases.>",
  "corrections": [
    {"original": "<one exact sentence copied from the essay>", "issue": "<brief, in English: what is wrong with this sentence>", "corrected": "<the sentence rewritten correctly>"},
    ... 3-5 items, the most important errors in the essay ...
  ]
}

Rules:
- The essay must be at least 500 words. If it is shorter, say so in "overall" and cap the score at 85.
- The thesis sentence should be grammatically correct. How strictly to judge it follows the level guidance above: strict for high school, lenient for elementary levels.
- All feedback fields must be in English. Quote the student's English exactly in "corrections".
- "corrections" must quote the student's sentences word for word. Do not invent sentences the student did not write.
- Score 90-100: excellent; 80-89: good; 70-79: fair; 60-69: weak; below 60: needs major revision. Apply the bands with the level guidance in mind: the same essay quality scores higher at a lower level.
- End with two separate final comments: "comment_zh" in Chinese (about the same length as the style example) and "comment_en" in English (about 50-60 English words). Keep them as two separate fields, not mixed together.
- comment_zh and comment_en must each say concretely what is good about the essay: clear thinking, sound structure, and where the main point is — naming the specific content, not generic praise. comment_zh follows the two style examples above and is about the same length as them; comment_en follows the Sean example (praise, then 'To make it even stronger, ...') and is about 50-60 words. The length does not need to be exact — content and specificity matter more.`;
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

function stripFences(s: string): string {
  return s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders() });
  }
  const headers = { ...corsHeaders(), "Content-Type": "application/json" };
  try {
    const { submission_id } = await req.json();
    if (!submission_id) {
      return new Response(JSON.stringify({ error: "missing submission_id" }), { status: 400, headers });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const apiKey = Deno.env.get("AI_API_KEY");
    if (!apiKey) {
      // No key configured: mark the submission failed instead of leaving it
      // stuck on "submitted" forever, so the teacher backend shows the truth.
      await supabase.from("essay_submissions").update({ status: "ai_failed" }).eq("id", submission_id);
      return new Response(JSON.stringify({ error: "AI_API_KEY secret is not set" }), { status: 500, headers });
    }
    const baseUrl = (Deno.env.get("AI_API_BASE_URL") || "https://api.openai.com/v1").replace(/\/$/, "");
    const model = Deno.env.get("AI_MODEL") || "gemini-3.5-flash";

    const { data: sub, error: fetchErr } = await supabase
      .from("essay_submissions")
      .select("*, essay_assignments(title, prompt, level)")
      .eq("id", submission_id)
      .single();
    if (fetchErr || !sub) {
      return new Response(JSON.stringify({ error: "submission not found" }), { status: 404, headers });
    }

    const assignment = (sub as any).essay_assignments;
    const level = (assignment?.level as string) || "初中";
    const userContent = [
      `Assignment: ${assignment?.title ?? ""}`,
      `Prompt/requirements: ${assignment?.prompt ?? ""}`,
      `Student: ${(sub as any).student_name} (${(sub as any).class})`,
      `Word count (student page): ${(sub as any).word_count ?? "unknown"}`,
      "",
      "Essay:",
      (sub as any).essay_text,
    ].join("\n");

    const aiRes = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: buildSystemPrompt(level) },
          { role: "user", content: userContent },
        ],
      }),
    });
    if (!aiRes.ok) {
      const detail = await aiRes.text();
      console.error("AI API error", aiRes.status, detail.slice(0, 500));
      await supabase.from("essay_submissions").update({ status: "ai_failed" }).eq("id", submission_id);
      return new Response(JSON.stringify({ error: "AI API error", status: aiRes.status }), { status: 502, headers });
    }

    const aiJson = await aiRes.json();
    const raw = aiJson?.choices?.[0]?.message?.content ?? "";
    let feedback;
    try {
      feedback = JSON.parse(stripFences(raw));
    } catch {
      console.error("AI returned non-JSON", raw.slice(0, 500));
      await supabase.from("essay_submissions").update({ status: "ai_failed" }).eq("id", submission_id);
      return new Response(JSON.stringify({ error: "AI returned invalid JSON" }), { status: 502, headers });
    }

    const score = typeof feedback.score === "number"
      ? Math.max(0, Math.min(100, Math.round(feedback.score)))
      : null;
    const { error: updErr } = await supabase.from("essay_submissions").update({
      ai_feedback: feedback,
      ai_score: score,
      word_count: typeof feedback.word_count === "number" ? feedback.word_count : (sub as any).word_count,
      status: "ai_reviewed",
    }).eq("id", submission_id);
    if (updErr) throw updErr;

    return new Response(JSON.stringify({ ok: true, submission_id, ai_score: score }), { headers });
  } catch (e) {
    console.error(e);
    return new Response(JSON.stringify({ error: String((e as any)?.message || e) }), { status: 500, headers });
  }
});
