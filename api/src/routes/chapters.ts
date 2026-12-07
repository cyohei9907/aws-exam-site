import { FastifyPluginAsync } from 'fastify';
import { loadChapter, QuestionTranslation } from '../lib/gcs';
import { rubyFor } from '../lib/furigana';

// ─── Free chapters policy ─────────────────────────────────────────────────────

// >1000q → 30% of chapters free; 500–900q → 3 chapters free; <500q → app only
const FREE_CHAPTERS: Record<string, number[]> = {
  'saa-c03': [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17], // ch1-17 free on web; ch18 (押题) locked
  'sap-c02': [1, 2, 3, 10],             // 888q (ch10 = reviewed set, free on web)
  'clf-c02': [1, 2, 3],             // 1087q / 11ch → 30% = 3
  'dva-c02': [1, 2, 3],             // 1251q / 13ch → 30% = 3
  'dop-c02': [1, 2, 3],             // 632q
  'aip-c01': [],
  'gcp-pca': [1, 2],
  'aif-c01': [1, 2, 3],             // 528q
  'soa-c02': [1],                   // 469q — Ch.1 free preview
  'ans-c01': [1],                   // 289q — Ch.1 free preview
  'dea-c01': [1],                   // 240q — Ch.1 free preview
  'mla-c01': [],                    //  91q — app only (too few to split)
  'mls-c01': [],                    // no data — app only
  'das-c01': [],                    // no data — app only
  'scs-c02': [1],                   // 286q — Ch.1 free preview
};

function isFreeChapter(certId: string, chapter: number): boolean {
  const list = FREE_CHAPTERS[certId];
  if (list === undefined) return false;
  return list.includes(chapter);
}

// ─── Types ────────────────────────────────────────────────────────────────────

type Lang = 'ja' | 'en' | 'zh';

interface GetChapterQuery {
  lang?: string;
  furigana?: string;
}

interface CheckBody {
  question_id: string;
  selected: string[];
}

interface CheckQuerystring {
  lang?: string;
}

// ─── Route plugin ─────────────────────────────────────────────────────────────

const chaptersRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/certs/:certId/chapters/:chapterId?lang=ja
  fastify.get<{
    Params: { certId: string; chapterId: string };
    Querystring: GetChapterQuery;
  }>('/certs/:certId/chapters/:chapterId', async (request, reply) => {
    const { certId, chapterId: chapterIdStr } = request.params;
    const chapterId = parseInt(chapterIdStr, 10);

    if (isNaN(chapterId)) {
      return reply.code(400).send({ code: 'invalid_chapter', message: 'chapterId must be an integer' });
    }

    if (!isFreeChapter(certId, chapterId)) {
      return reply.code(403).send({
        code: 'premium_required',
        message: 'This chapter requires the iOS app',
      });
    }

    const rawLang = request.query.lang ?? 'ja';
    if (!['ja', 'en', 'zh'].includes(rawLang)) {
      return reply.code(400).send({ code: 'invalid_lang', message: 'lang must be ja, en, or zh' });
    }
    const lang = rawLang as Lang;

    const questions = await loadChapter(certId, chapterId);

    const wantRuby = lang === 'ja' && request.query.furigana === '1';
    const result = await Promise.all(questions.map(async (q) => {
      const translation: QuestionTranslation | undefined = q[lang];
      const ruby = wantRuby && translation
        ? await rubyFor(`${q.id}:${q.updated_at ?? ''}`, translation).catch((err) => {
            request.log.warn({ err }, 'furigana generation failed');
            return undefined;
          })
        : undefined;
      return {
        id: q.id,
        cert_id: q.cert_id,
        type: q.type,
        num_options: q.num_options,
        difficulty: q.difficulty,
        chapter: q.chapter,
        correct_answers: q.correct_answers,
        translation: translation
          ? {
              stem: translation.stem,
              options: translation.options,
              analysis: translation.analysis,
            }
          : null,
        ...(ruby ? { ruby } : {}),
      };
    }));

    return reply.send(result);
  });

  // POST /api/certs/:certId/chapters/:chapterId/check
  fastify.post<{
    Params: { certId: string; chapterId: string };
    Querystring: CheckQuerystring;
    Body: CheckBody;
  }>('/certs/:certId/chapters/:chapterId/check', async (request, reply) => {
    const { certId, chapterId: chapterIdStr } = request.params;
    const chapterId = parseInt(chapterIdStr, 10);

    if (isNaN(chapterId)) {
      return reply.code(400).send({ code: 'invalid_chapter', message: 'chapterId must be an integer' });
    }

    if (!isFreeChapter(certId, chapterId)) {
      return reply.code(403).send({
        code: 'premium_required',
        message: 'This chapter requires the iOS app',
      });
    }

    const { question_id, selected } = request.body;

    if (!question_id || !Array.isArray(selected)) {
      return reply.code(400).send({ code: 'invalid_body', message: 'question_id and selected are required' });
    }

    const questions = await loadChapter(certId, chapterId);
    const question = questions.find((q) => q.id === question_id);

    if (!question) {
      return reply.code(404).send({ code: 'not_found', message: 'Question not found' });
    }

    const sortedSelected = [...selected].sort();
    const sortedCorrect = [...question.correct_answers].sort();
    const correct =
      sortedSelected.length === sortedCorrect.length &&
      sortedSelected.every((ans, i) => ans === sortedCorrect[i]);

    const rawLang = request.query.lang ?? 'ja';
    const lang: Lang = (['ja', 'en', 'zh'] as Lang[]).includes(rawLang as Lang)
      ? (rawLang as Lang)
      : 'ja';

    const translation = question[lang];
    const analysis = translation?.analysis ?? question.en?.analysis ?? '';

    return reply.send({
      correct,
      correct_answers: question.correct_answers,
      analysis,
    });
  });
};

export default chaptersRoutes;
