# M2 Essay Grading — 作文批改网站

学生交作文 → AI 先批改一遍（意见 + 初分）→ 老师在后台看 AI 的意见，再加自己的批改和最后的分数。

做法和单词测试网站同一套：GitHub Pages 静态站 + Supabase（复用 ww3000-quiz 项目）存数据。

## 文件清单

| 文件 | 说明 |
|---|---|
| `index.html` | 学生页：填姓名/班级 → 只看到老师指定给自己班的作业 → 写作文（实时字数）→ 提交 |
| `teacher.html` | 教师后台：密码 `971013`（写在 `common.js` 顶部的 `TEACHER_PASSWORD` 常量里）。按班级/作业/状态/姓名筛，点一行看全文 + AI 意见，填老师批改和最后分数保存，导出 CSV，可重新 AI 批改 |
| `common.js` | Supabase 地址 + anon key、教师密码、字数统计、AI 函数地址 |
| `common.css` | 样式（深绿 #14532D、深青 #0A3542，手机上好用） |
| `sql/create_tables.sql` | 建表 SQL（两张表 + RLS + policy），在 Supabase SQL Editor 里执行 |
| `supabase/functions/grade-essay/index.ts` | Edge Function：读提交 → 调 AI 对话接口按格格的标准批改 → 回填 AI 意见/初分 |
| `README.md` | 本文件 |

## 流程

1. 老师在 Supabase dashboard 的 Table Editor 里，在 `essay_assignments` 表加一行：班级、标题、题目要求、截止日期、是否启用。
2. 学生打开学生页，填姓名和班级，只能看到自己班已启用的作业，选一篇，写作文，实时看到字数（要求不少于 500 词，少了会提醒，仍可提交）。
3. 提交后写入 `essay_submissions`（状态 `submitted`），页面同时在后台触发 Edge Function；AI 批改完回填 `ai_feedback`（JSON：thesis / structure / evidence / language / strengths / improvements / overall，英文写，再加 `corrections` 数组逐句改错，每条有学生原句、问题、改后句子，后台按 Google Docs 批注样式显示）+ `ai_score`（0–100），状态变 `ai_reviewed`。失败则状态变 `ai_failed`，老师可在后台点“重新 AI 批改”。
4. 老师在 `teacher.html` 输密码进入，点一行看全文和 AI 意见，填老师批改意见和最后分数，保存后状态变 `teacher_reviewed`。可导出 CSV（带全文和 AI 意见）。

## 上线步骤（走浏览器，由主号操作）

### 1. 建库并推送
- 浏览器登录 GitHub（jiajiasoso917），新建**公开**空仓库 `m2-essay-grading`（不要勾 README/.gitignore/license）。
- 把本目录所有文件推送到 `main` 分支。

### 2. 开 GitHub Pages
- 仓库 Settings → Pages → Source 选 Deploy from a branch，分支 `main`、目录 `/ (root)`，保存。
- 等一两分钟，学生页：`https://jiajiasoso917.github.io/m2-essay-grading/`
- 教师后台：`https://jiajiasoso917.github.io/m2-essay-grading/teacher.html`
- 注意：刚开 Pages 的头一分钟可能 404（站点还在生成），刷新即好，和单词网站一样。

### 3. 建表（Supabase SQL Editor）
- 打开 https://supabase.com/dashboard/project/eevflnkhcramoqaxvooo ，左侧 SQL Editor → New query，粘贴 `sql/create_tables.sql` 全文，Run。
- 建完等一分钟再让学生用：PostgREST 会缓存表结构，刚建完立刻调 API 可能报 PGRST204，重试即好（单词网站遇到过同样情况）。
- 建两张表：
  - `essay_assignments`：id、class（班级）、title（标题）、prompt（题目要求）、due_date（截止日期）、is_active（是否启用）、created_at
  - `essay_submissions`：id、student_name（学生姓名）、class（班级）、assignment_id（作业）、essay_text（作文全文）、word_count（字数）、ai_feedback（AI 意见，JSON）、ai_score（AI 初分）、teacher_feedback（老师批改）、teacher_score（老师最后分数）、status（状态：submitted / ai_reviewed / ai_failed / teacher_reviewed）、submitted_at（提交时间）

### 4. 部署 Edge Function + 配 API key（⚠️ 现在堵在这里）
- 本地装好 Supabase CLI 并登录后，在仓库根目录执行：
  ```
  supabase link --project-ref eevflnkhcramoqaxvooo
  supabase functions deploy grade-essay
  ```
- **还缺 AI_API_KEY**：函数调的是 OpenAI 兼容的 chat completions 接口，需要一个 key 才能跑。设置：
  ```
  supabase secrets set AI_API_KEY=你的key
  ```
  可选：`AI_API_BASE_URL`（默认 `https://api.openai.com/v1`，换别的兼容接口就改这个）、`AI_MODEL`（默认 `gpt-4o-mini`）。
- 注意：`response_format: {type: "json_object"}` 有的兼容接口不支持，如果部署后 AI 报错，先把函数里这一行删掉再部署。

### 5. 测试
1. 在 `essay_assignments` 表加一行测试作业（班级填你自己的测试班级，is_active = true）。
2. 打开学生页，用测试班级提交一篇 500 词以上的英文作文，确认提交成功、字数显示对。
3. 等半分钟到一分钟，进 `teacher.html`，看 AI 初分和意见出来没有；再填老师批改和分数保存，看状态变成“老师已批改”。
4. 测完把测试行在 dashboard 里删掉。

## AI 批改标准（写在函数里）

- 按档次打分（建作业时选）：小学中年级、小学高年级、初中、高中。小学打分放宽，高中收紧；同一篇作文，档次越低分越高。没填档次的老作业按初中算。班级代码决定档次：L4=小学中年级、L5=小学高年级、MS=初中、HS=高中，填班级时自动选好，建作业时也按班级代码为准。
- Thesis 句子语法：高中必须严格，有语法错必须指出来、必须扣分；初中按正常标准；小学只要中心思想清楚就行，不硬扣 thesis 语法。
- 不少于 500 词：少了要在总评里说明，分数上限 85。
- 评结构（开头/段落/结尾、衔接）、论据（文本证据、论证是否成立）、语言（语法、拼写、词汇、句式多样性，引用 2–3 处错误并给改正）。
- 意见用英文写；逐句改错放进 `corrections` 数组（原句、问题、改后句子），后台按 Google Docs 批注样式显示。最后给两段分开的评语：中文按 Mia 范例和 Sean 范本风格写（点出具体证据、论点、修改处，长度与范例相当）、英文按 Sean 范本写（先夸具体优点，再说 To make it even stronger，约 50–60 词）；字数不卡死。分数 90–100 优秀、80–89 良好、70–79 一般、60–69 偏弱、60 以下大改。
- 用的模型是 gemini-3.5-flash（比原来的 flash-lite 大一档）。

## 安全限制（和单词网站一样，务必转告格格）

- anon key 是公开的客户端 key，嵌在网页 JS 里，任何人看源码都能拿到。
- RLS 允许 anon 读 `essay_submissions`，所以懂技术的人拿着 key 可以直接调 API 读到全部学生作文、也可以改分数。
- teacher.html 的密码只是页面门禁，密码本身也写在页面源码里，防随手点开，不防懂技术的人。
- 真正的隔离要靠 service_role key + 后端接口，不在本次静态站方案里；现阶段这个后台适合“老师自己看和批改”，不适合当作保密系统。
- 免费 Supabase 项目 7 天无人使用会被暂停，暂停期间学生交不了卷（页面会报错），去 dashboard 唤醒即可；已交的作文不受影响。
