-- Expand-only migration. Existing sessions continue to read their related template.
ALTER TABLE "InterviewSession" ADD COLUMN "templateSnapshot" JSONB;

-- Snapshot existing sessions at deployment time so a later template edit
-- cannot change the interview definition they were created with.
UPDATE "InterviewSession" AS session
SET "templateSnapshot" = jsonb_build_object(
  'version', 1,
  'templateId', template."id",
  'roleTitle', template."roleTitle",
  'seniority', template."seniority"::text,
  'jobDescription', template."jobDescription",
  'requiredSkills', to_jsonb(template."requiredSkills"),
  'competencies', template."competencies",
  'systemPrompt', template."systemPrompt",
  'greeting', template."greeting",
  'closingRemark', template."closingRemark",
  'voiceId', template."voiceId",
  'language', template."language",
  'durationMinutes', template."durationMinutes",
  'maxDurationMinutes', template."maxDurationMinutes",
  'allowFollowUps', template."allowFollowUps",
  'maxFollowUpsPerQ', template."maxFollowUpsPerQ",
  'interruptible', template."interruptible",
  'recordVideo', template."recordVideo",
  'questions', COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'id', question."id",
        'order', question."order",
        'kind', question."kind"::text,
        'prompt', question."prompt",
        'expectedRubric', question."expectedRubric",
        'followUpHints', to_jsonb(question."followUpHints"),
        'competencyKey', question."competencyKey",
        'weight', question."weight",
        'timeBudgetSec', question."timeBudgetSec",
        'required', question."required"
      ) ORDER BY question."order"
    )
    FROM "QuestionSpec" AS question
    WHERE question."templateId" = template."id"
  ), '[]'::jsonb)
)
FROM "InterviewTemplate" AS template
WHERE session."templateId" = template."id";

-- Existing rows used to contain `<random>.<signature>`. Keep only the random
-- lookup component; the application reconstructs the signature when needed.
-- This preserves every invite URL while making a database-only read
-- insufficient to impersonate a candidate.
UPDATE "InterviewSession"
SET "token" = split_part("token", '.', 1)
WHERE position('.' in "token") > 0;
