-- M2 Essay Grading: create tables in the ww3000-quiz Supabase project.
-- Run this in Supabase Dashboard → SQL Editor (project eevflnkhcramoqaxvooo).
-- After running, wait about a minute before the first API call: PostgREST
-- caches the schema, so the first call right after creating a table can
-- return PGRST204; retry after a minute and it works.

-- 1) 作业表：老师在 dashboard 的 Table Editor 里指定每个班的作文作业。
create table if not exists public.essay_assignments (
  id bigint generated always as identity primary key,
  class text not null,          -- 班级，如 B2S1
  title text not null,          -- 标题，如 "The Warden 读后感"
  prompt text not null,         -- 题目要求（全文展示给学生）
  due_date date,                -- 截止日期（可空）
  level text,                   -- 档次：小学中年级 / 小学高年级 / 初中 / 高中（打分标准按档次放宽或收紧）
  is_active boolean not null default true,  -- 是否启用；停用的作业学生页看不到
  created_at timestamptz not null default now()
);

-- 2) 提交表：学生交作文；AI 意见/初分由 Edge Function 回填；老师批改由 teacher.html 回填。
create table if not exists public.essay_submissions (
  id bigint generated always as identity primary key,
  student_name text not null,   -- 学生姓名
  class text not null,          -- 班级
  assignment_id bigint not null references public.essay_assignments(id),  -- 作业
  essay_text text not null,     -- 作文全文
  word_count integer,           -- 字数（学生页算的；Edge Function 会用 AI 数的校对）
  ai_feedback jsonb,            -- AI 意见（JSON：thesis/structure/evidence/language/strengths/improvements/overall）
  ai_score integer,             -- AI 初分（0–100）
  teacher_feedback text,        -- 老师批改
  teacher_score integer,        -- 老师最后分数（0–100）
  status text not null default 'submitted'
    check (status in ('submitted', 'ai_reviewed', 'ai_failed', 'teacher_reviewed')),
  submitted_at timestamptz not null default now()
);

create index if not exists essay_submissions_assignment_idx on public.essay_submissions (assignment_id);
create index if not exists essay_submissions_class_idx on public.essay_submissions (class);

alter table public.essay_assignments enable row level security;
alter table public.essay_submissions enable row level security;

-- 学生要读到自己班被指定的作业（只读）。
-- 先 DROP 再 CREATE，SQL 重跑也不会因为 policy 已存在而报错。
drop policy if exists "Anyone can read essay assignments" on public.essay_assignments;
create policy "Anyone can read essay assignments"
  on public.essay_assignments for select using (true);

-- 学生提交作文（只写）。
drop policy if exists "Anyone can submit essays" on public.essay_submissions;
create policy "Anyone can submit essays"
  on public.essay_submissions for insert with check (true);

-- 教师后台（teacher.html 用 anon key）要读全部提交、写老师批改。
-- 注意：和单词网站一样，anon key 是公开的，懂技术的人拿着 key 也能直接调 API
-- 读到全部作文、改分数；这里防的是随手点开，不是保密系统。
drop policy if exists "Anyone can read essay submissions" on public.essay_submissions;
create policy "Anyone can read essay submissions"
  on public.essay_submissions for select using (true);
drop policy if exists "Anyone can update essay submissions" on public.essay_submissions;
create policy "Anyone can update essay submissions"
  on public.essay_submissions for update using (true) with check (true);

-- 已有表加档次字段（2026-12-05）：新表已在上面建好，老表跑这一句。
alter table public.essay_assignments add column if not exists level text;
