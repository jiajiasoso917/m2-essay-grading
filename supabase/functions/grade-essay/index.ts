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

// 格格的作文标准：按档次打分——小学中年级、小学高年级、初中、高中；小学打分放宽，高中收紧；不少于 500 词；意见写英文，逐句改错像 Google Docs 批注一样给原文和改后；最后给两段分开的评语，中文约 50 字、英文约 50 词。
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
  "comment_zh": "<in Chinese: final comment addressed to the student. STRICT LENGTH: 45-55 Chinese characters, never more than 55. It must say concretely what is good about THIS essay: whether the thinking is clear (思路清晰), the structure is sound (结构合理), and where the main point is (论点在哪里, e.g. what the student argued about the story). Name the specific content, not generic praise. Avoid stock phrases such as 太棒了、继续保持、越写越棒.>",
  "comment_en": "<in English: final comment addressed to the student. STRICT LENGTH: 45-55 English words, never more than 55. It must say concretely what is good about THIS essay: whether the thinking is clear, the structure is sound, and where the main point is. Name the specific content, not generic praise. Avoid stock phrases such as 'outstanding', 'fantastic work', 'keep up the great work'.>",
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
- End with two separate final comments: "comment_zh" in Chinese (about 50 Chinese characters, aim for 45-55) and "comment_en" in English (about 50 English words, aim for 45-55 words). Keep them as two separate fields, not mixed together.
- comment_zh and comment_en must each say concretely what is good about the essay: clear thinking, sound structure, and where the main point is — naming the specific content, not generic praise. Keep comment_zh within 45-55 Chinese characters and comment_en within 45-55 English words; do not exceed these limits.`;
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
