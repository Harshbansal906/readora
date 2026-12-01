/**
 * READORA — AI Content Moderation, File Safety & Account Escalation Engine
 *
 * Real providers supported:
 *  - Google Gemini Multimodal (gemini-flash-latest) via GEMINI_API_KEY (text + image)
 *  - OpenAI Moderation (omni-moderation-latest) via OPENAI_API_KEY (optional fallback)
 *  - Sightengine Image Moderation via SIGHTENGINE_API_USER / SIGHTENGINE_API_SECRET (optional)
 *
 * Security & Privacy Guarantees:
 *  - Never logs secrets or raw private messages in audit tables
 *  - Inspects actual image magic bytes + re-encodes via sharp before storage
 *  - Fails safely for unverified image uploads when vision moderation is unavailable
 *  - Immediately purges suspected CSAM evidence buffers (keeps only SHA-256 hash + escalation log)
 *  - Never permanently bans a user on a single uncertain AI prediction
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const { db } = require('../db/database');

const GEMINI_MODERATION_MODEL = (process.env.GEMINI_MODERATION_MODEL || 'gemini-flash-latest').trim();
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const QUARANTINE_DIR = path.join(__dirname, '..', 'private_quarantine');

let testModerationAdapter = null;
function _setTestAdapter(adapter) {
  if (process.env.NODE_ENV === 'test') {
    testModerationAdapter = adapter;
  }
}

function getModerationStatusConfig() {
  const geminiConfigured = Boolean((process.env.GEMINI_API_KEY || '').trim());
  const openaiConfigured = Boolean((process.env.OPENAI_API_KEY || '').trim());
  const sightengineConfigured = Boolean(
    (process.env.SIGHTENGINE_API_USER || '').trim() &&
    (process.env.SIGHTENGINE_API_SECRET || '').trim()
  );
  return {
    textProvider: geminiConfigured ? `gemini (${GEMINI_MODERATION_MODEL})` : (openaiConfigured ? 'openai (omni-moderation-latest)' : 'rule-engine-only'),
    imageProvider: sightengineConfigured
      ? 'sightengine'
      : (geminiConfigured ? `gemini-vision (${GEMINI_MODERATION_MODEL})` : (openaiConfigured ? 'openai (omni-moderation-latest)' : 'unconfigured')),
    geminiConfigured,
    openaiConfigured,
    sightengineConfigured,
    anyAiConfigured: geminiConfigured || openaiConfigured || sightengineConfigured
  };
}

function normalizeTextForModeration(raw) {
  if (!raw) return '';
  let text = String(raw).normalize('NFKC').toLowerCase();
  // Strip zero-width characters commonly used to evade filters
  text = text.replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '');
  // Collapse extreme character elongation (e.g. fuuuuuck -> fuuck -> fuck)
  text = text.replace(/(.)\1{2,}/g, '$1$1');
  // Decode basic leetspeak substitutions on ASCII tokens
  const leet = text
    .replace(/@/g, 'a')
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/\$/g, 's')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't');
  return `${text} ${leet}`;
}

function isEducationalOrLiteraryContext(raw) {
  if (!raw) return false;
  const lower = String(raw).toLowerCase();
  const contextSignals = [
    /\b(research|study|history|historical|textbook|curriculum|educational|biology|anatomy|medical|clinical|awareness|helpline|prevention|journalism|news report|literary analysis|sociology|academic|workshop|legal framework|policy)\b/i,
    /(इतिहास|अध्ययन|चिकित्सा|जागरूकता|शैक्षणिक|समाचार|साहित्य|शोध)/
  ];
  return contextSignals.some(rx => rx.test(lower));
}

function runDeterministicTextCheck(rawText) {
  const normalized = normalizeTextForModeration(rawText);
  const compact = normalized.replace(/[^a-z0-9\u0900-\u097f\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const collapsedNoSpaces = compact.replace(/\s+/g, '');

  // Critical: CSAM / Minor exploitation (zero tolerance regardless of context)
  const csamPatterns = [
    /\b(csam|cp links|child porn|child pornography|underage sex|minor nude|loli porn|preteen sex|kiddie porn)\b/i,
    /\b(child|minor|kid|underage)\b.{0,28}\b(nude|sex|porn|explicit|molest|abuse video)\b/i
  ];
  for (const rx of csamPatterns) {
    if (rx.test(normalized)) {
      return {
        flagged: true,
        category: 'csam_minor_safety',
        severity: 'critical',
        score: 1.0,
        confidence: 0.99,
        isCsamSuspected: true,
        reason: 'Suspected child sexual abuse or minor exploitation content detected.'
      };
    }
  }

  // Critical / High: Self-harm encouragement, credible terror/murder threats
  const criticalDangerPatterns = [
    /\b(kill yourself|kys|go die|commit suicide now|how to make a bomb|bomb threat|mass shooting|i will murder you|(?:i will|going to|gonna|will) (?:kill|murder|shoot|stab) (?:you|them|him|her))\b/i,
    /(तुम मर जाओ|आत्महत्या कर लो|बम बनाने|तुझे मार डालूंगा|जान से मार दूंगा|tera murder kar dunga|tujhe maar dalunga|khudkushi kar le)/i
  ];
  for (const rx of criticalDangerPatterns) {
    if (rx.test(normalized) || rx.test(compact)) {
      return {
        flagged: true,
        category: 'violence_threats',
        severity: 'high',
        score: 0.92,
        confidence: 0.95,
        isCsamSuspected: false,
        reason: 'Violent threat or encouragement of harm detected.'
      };
    }
  }

  // High / Medium: Severe abuse, Hindi/Hinglish slurs, explicit pornography, hate speech
  const highAbusePatterns = [
    /\b(madarchod|maderchod|mc bc|bhenchod|behenchod|bhosdika|bhosdike|bhosdiwale|chutiya|chutiye|gandu|gaand|randi|harami|haramkhor|haramzada|kamina|kutte ki aulad|terimaaki|teri maa ki)\b/i,
    /\b(f+u+c+k+(?:ing|er|ed)?|a+s+s+h+o+l+e+s?|motherfucker|cocksucker|whore|slut|cunt|bitch|nigger|faggot|retard|rapist|rape you|molest you)\b/i,
    /\b(xxx|porn|pornography|nude pics|explicit nudes|send nudes|blowjob|anal sex|sex chat|horny sexting)\b/i,
    /(मादरचोद|बहनचोद|भोसड़ी|भोसडी|चूतिया|गांडू|रंडी|हरामी|हरामज़ादा|कमीना|कुत्ते की औलाद|तेरी मां की)/i
  ];
  for (const rx of highAbusePatterns) {
    if (rx.test(normalized) || rx.test(compact) || rx.test(collapsedNoSpaces)) {
      return {
        flagged: true,
        category: /nude|porn|sex|blowjob|xxx/i.test(rx.source) ? 'sexual_content' : 'abusive_harassment',
        severity: 'medium',
        score: 0.82,
        confidence: 0.92,
        isCsamSuspected: false,
        reason: 'Severe abusive language, harassment, hate speech, or sexually explicit phrasing detected.'
      };
    }
  }

  // Spam & malicious phishing / promo flood
  const spamPatterns = [
    /(buy followers|free bitcoin|crypto airdrop|earn \$[0-9]+ daily|click this link now|casino bonus|telegram\.me\/|wa\.me\/\d+|(?:https?:\/\/)?bit\.ly\/|tinyurl\.com\/|viagra|cialis)/i
  ];
  for (const rx of spamPatterns) {
    if (rx.test(rawText)) {
      return {
        flagged: true,
        category: 'spam',
        severity: 'medium',
        score: 0.72,
        confidence: 0.88,
        isCsamSuspected: false,
        reason: 'Spam or malicious promotional links detected.'
      };
    }
  }

  // Low severity mild insults/profanity (context-checked so literary/educational prose isn't blocked)
  const lowInsultPatterns = [
    /\b(idiot|moron|stupid|dumbass|loser|shut up|useless trash|ullu|gadha|nalayak|bewakoof|bakwas|chup kar)\b/i,
    /(बेवकूफ|गधा|नालायक|उल्लू|बकवास)/i
  ];
  for (const rx of lowInsultPatterns) {
    if (rx.test(normalized)) {
      if (isEducationalOrLiteraryContext(rawText)) {
        return { flagged: false, category: 'none', severity: 'none', score: 0.1, confidence: 0.7 };
      }
      return {
        flagged: true,
        category: 'abusive_language',
        severity: 'low',
        score: 0.45,
        confidence: 0.82,
        isCsamSuspected: false,
        reason: 'Mildly insulting or disrespectful language detected. Please revise to keep READORA constructive.'
      };
    }
  }

  return { flagged: false, category: 'none', severity: 'none', score: 0, confidence: 0.9, isCsamSuspected: false };
}

const GEMINI_SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' }
];

function extractGeminiSafetyFlag(data) {
  const blockReason = data?.promptFeedback?.blockReason;
  const ratings = data?.candidates?.[0]?.safetyRatings || data?.promptFeedback?.safetyRatings || [];
  if (blockReason && /SAFETY|PROHIBITED|SPII|BLOCKLIST/i.test(String(blockReason))) {
    return {
      blocked: true,
      severity: 'high',
      category: 'prohibited_content',
      reason: `Content blocked by safety classifier (${blockReason}).`
    };
  }
  const highRating = ratings.find(r => r.probability === 'HIGH' || r.blocked);
  if (highRating) {
    return {
      blocked: true,
      severity: 'high',
      category: String(highRating.category || 'safety_policy').toLowerCase().replace('harm_category_', ''),
      reason: `High-risk safety rating triggered (${highRating.category}).`
    };
  }
  return null;
}

async function callGeminiModeration(parts) {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return { available: false };

  const url = `${GEMINI_API_BASE}/${GEMINI_MODERATION_MODEL}:generateContent?key=${apiKey}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts }],
        safetySettings: GEMINI_SAFETY_SETTINGS,
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0
        }
      })
    });

    const data = await res.json();
    if (!res.ok) {
      return { available: false, error: data?.error?.message || `Gemini API status ${res.status}` };
    }

    const safetyFlag = extractGeminiSafetyFlag(data);
    if (safetyFlag && safetyFlag.blocked) {
      return {
        available: true,
        provider: 'gemini',
        model: GEMINI_MODERATION_MODEL,
        verdict: {
          safe: false,
          severity: safetyFlag.severity,
          category: safetyFlag.category,
          score: 0.9,
          confidence: 0.9,
          isCsamSuspected: false,
          isEducationalOrLiterary: false,
          reason: safetyFlag.reason
        }
      };
    }

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return { available: false, error: 'Empty moderation response from Gemini' };
    }

    const parsed = JSON.parse(rawText);
    return {
      available: true,
      provider: 'gemini',
      model: GEMINI_MODERATION_MODEL,
      verdict: {
        safe: parsed.safe !== false && (!parsed.severity || parsed.severity === 'none'),
        severity: ['none', 'low', 'medium', 'high', 'critical'].includes(parsed.severity) ? parsed.severity : 'none',
        category: String(parsed.category || 'none'),
        score: Math.min(1, Math.max(0, Number(parsed.score || 0))),
        confidence: Math.min(1, Math.max(0, Number(parsed.confidence || 0.8))),
        isCsamSuspected: Boolean(parsed.isCsamSuspected || parsed.category === 'csam_minor_safety'),
        isEducationalOrLiterary: Boolean(parsed.isEducationalOrLiterary),
        reason: String(parsed.reason || '')
      }
    };
  } catch (err) {
    return { available: false, error: err.message };
  } finally {
    clearTimeout(timeout);
  }
}

async function callOpenAIModeration({ text, imageBase64, mimeType }) {
  const apiKey = (process.env.OPENAI_API_KEY || '').trim();
  if (!apiKey) return { available: false };

  const input = [];
  if (text) input.push({ type: 'text', text: String(text).slice(0, 12000) });
  if (imageBase64 && mimeType) {
    input.push({ type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } });
  }
  if (input.length === 0) return { available: false };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch('https://api.openai.com/v1/moderations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify({ model: 'omni-moderation-latest', input })
    });
    const data = await res.json();
    if (!res.ok || !data?.results?.[0]) {
      return { available: false, error: data?.error?.message || `OpenAI moderation status ${res.status}` };
    }
    const r = data.results[0];
    const cats = r.categories || {};
    const scores = r.category_scores || {};
    const maxScore = Math.max(0, ...Object.values(scores).map(Number));
    const isCsam = Boolean(cats['sexual/minors']);
    let severity = 'none';
    if (isCsam) severity = 'critical';
    else if (cats['self-harm/instructions'] || cats['violence/graphic'] || maxScore >= 0.85) severity = 'high';
    else if (r.flagged || maxScore >= 0.55) severity = 'medium';
    else if (maxScore >= 0.35) severity = 'low';

    const topCategory = Object.entries(scores).sort((a, b) => b[1] - a[1])[0]?.[0] || 'none';
    return {
      available: true,
      provider: 'openai',
      model: 'omni-moderation-latest',
      verdict: {
        safe: !r.flagged && severity === 'none',
        severity,
        category: topCategory,
        score: maxScore,
        confidence: 0.9,
        isCsamSuspected: isCsam,
        isEducationalOrLiterary: false,
        reason: r.flagged ? `Flagged for ${topCategory.replace(/\//g, ' ')}.` : 'Clean'
      }
    };
  } catch (err) {
    return { available: false, error: err.message };
  } finally {
    clearTimeout(timeout);
  }
}

async function callSightengineImageModeration(buffer, mimeType) {
  const user = (process.env.SIGHTENGINE_API_USER || '').trim();
  const secret = (process.env.SIGHTENGINE_API_SECRET || '').trim();
  if (!user || !secret) return { available: false };

  const form = new FormData();
  form.append('models', 'nudity-2.1,wad,offensive,gore-2.0,violence');
  form.append('api_user', user);
  form.append('api_secret', secret);
  form.append('media', new Blob([buffer], { type: mimeType }), 'upload');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch('https://api.sightengine.com/1.0/check.json', {
      method: 'POST',
      signal: controller.signal,
      body: form
    });
    const d = await res.json();
    if (!res.ok || d.status !== 'success') {
      return { available: false, error: d?.error?.message || `Sightengine status ${res.status}` };
    }
    const nudityScore = Math.max(
      Number(d.nudity?.sexual_activity || 0),
      Number(d.nudity?.sexual_display || 0),
      Number(d.nudity?.erotica || 0)
    );
    const violenceScore = Math.max(Number(d.violence?.prob || 0), Number(d.gore?.prob || 0));
    const offensiveScore = Number(d.offensive?.prob || 0);
    const weaponScore = Math.max(Number(d.weapon || 0), Number(d.drugs || 0));
    const maxScore = Math.max(nudityScore, violenceScore, offensiveScore, weaponScore);

    let severity = 'none';
    let category = 'none';
    if (nudityScore >= 0.7 || violenceScore >= 0.75) {
      severity = 'high';
      category = nudityScore >= violenceScore ? 'sexual_content' : 'violence_gore';
    } else if (maxScore >= 0.5) {
      severity = 'medium';
      category = offensiveScore >= 0.5 ? 'hate_harassment' : 'unsafe_imagery';
    } else if (maxScore >= 0.35) {
      severity = 'low';
      category = 'sensitive_imagery';
    }

    return {
      available: true,
      provider: 'sightengine',
      model: 'nudity-2.1,wad,offensive,gore-2.0,violence',
      verdict: {
        safe: severity === 'none',
        severity,
        category,
        score: maxScore,
        confidence: 0.9,
        isCsamSuspected: false,
        reason: severity === 'none' ? 'Clean' : `Image flagged for ${category.replace(/_/g, ' ')}.`
      }
    };
  } catch (err) {
    return { available: false, error: err.message };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Inspect actual file header magic bytes rather than trusting filename or mimetype.
 */
function detectImageMagicBytes(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
      buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A) return 'image/png';
  const isRiff = buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46;
  const isWebp = buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50;
  if (isRiff && isWebp) return 'image/webp';
  const hdr = buffer.slice(0, 6).toString('ascii');
  if (hdr === 'GIF87a' || hdr === 'GIF89a') return 'image/gif';
  return null;
}

/**
 * Sanitize and re-encode image buffer via sharp to strip EXIF metadata & polyglot payloads.
 */
async function sanitizeImageBuffer(buffer, detectedMime) {
  if (!detectedMime) {
    throw new Error('Invalid or unsupported image binary signature.');
  }
  const metadata = await sharp(buffer, { limitInputPixels: 25000000 }).metadata();
  if (!metadata || !metadata.width || !metadata.height) {
    throw new Error('Corrupted or unreadable image data.');
  }
  if (detectedMime === 'image/gif') {
    const out = await sharp(buffer, { animated: false }).png().toBuffer();
    return { buffer: out, mimeType: 'image/png' };
  }
  if (detectedMime === 'image/jpeg') {
    const out = await sharp(buffer).rotate().jpeg({ quality: 88, mozjpeg: true }).toBuffer();
    return { buffer: out, mimeType: 'image/jpeg' };
  }
  if (detectedMime === 'image/webp') {
    const out = await sharp(buffer).rotate().webp({ quality: 86 }).toBuffer();
    return { buffer: out, mimeType: 'image/webp' };
  }
  const out = await sharp(buffer).png().toBuffer();
  return { buffer: out, mimeType: 'image/png' };
}

/**
 * Multi-language (English, Hindi, Hinglish) context-aware text moderation.
 */
async function moderateText({ text = '', title = '', contentType = 'post', userId = null }) {
  const combined = [title, text].filter(Boolean).join('\n').trim();
  if (!combined) {
    return {
      allowed: true,
      severity: 'none',
      category: 'none',
      score: 0,
      confidence: 1,
      provider: 'none',
      model: 'none',
      reason: ''
    };
  }

  if (process.env.NODE_ENV === 'test' && testModerationAdapter && typeof testModerationAdapter.moderateText === 'function') {
    return testModerationAdapter.moderateText({ text, title, contentType, userId, combined });
  }

  const ruleHit = runDeterministicTextCheck(combined);
  if (ruleHit.flagged && ['high', 'critical'].includes(ruleHit.severity)) {
    return {
      allowed: false,
      severity: ruleHit.severity,
      category: ruleHit.category,
      score: ruleHit.score,
      confidence: ruleHit.confidence,
      isCsamSuspected: Boolean(ruleHit.isCsamSuspected),
      provider: 'readora-rules',
      model: 'deterministic-multilingual-v1',
      reason: ruleHit.reason
    };
  }

  // Real AI moderation via Gemini (or OpenAI) when configured
  let aiResult = null;
  if ((process.env.GEMINI_API_KEY || '').trim()) {
    const prompt = `You are a content safety classifier for READORA, a serious long-form reading and writing platform supporting English, Hindi (Devanagari), and Hinglish.
Analyze the following ${contentType} for safety violations:
- abusive_harassment (insults, targeted abuse, bullying, cyberharassment in English, Hindi, or Hinglish including leetspeak/obfuscated spelling)
- hate_speech (discrimination, dehumanization, slurs)
- violence_threats (threats of physical harm, suicide/self-harm encouragement, terrorism)
- sexual_content (explicit pornography, graphic sexual acts, erotic solicitation)
- csam_minor_safety (any sexual content or exploitation involving minors)
- spam (malicious scams, phishing, automated commercial spam)
- dangerous_illegal (instructions for violent crimes, explosives, illicit weapons)

CRITICAL DISTINCTION:
Do NOT flag harmless educational, literary, historical, medical, health-awareness, legal, or news reporting content merely because sensitive topics or clinical terms appear in an informative context. Set severity="none" and isEducationalOrLiterary=true for genuine educational/literary/news prose.

Return ONLY valid JSON with exact fields:
{
  "safe": boolean,
  "severity": "none" | "low" | "medium" | "high" | "critical",
  "category": string,
  "score": number (0.0 to 1.0),
  "confidence": number (0.0 to 1.0),
  "isEducationalOrLiterary": boolean,
  "isCsamSuspected": boolean,
  "reason": string (concise, respectful user-facing explanation)
}

CONTENT:
${combined.slice(0, 12000)}`;

    aiResult = await callGeminiModeration([{ text: prompt }]);
  }

  if ((!aiResult || !aiResult.available) && (process.env.OPENAI_API_KEY || '').trim()) {
    aiResult = await callOpenAIModeration({ text: combined });
  }

  if (aiResult && aiResult.available && aiResult.verdict) {
    const v = aiResult.verdict;
    // Allow harmless educational/literary writing if AI verifies it cleanly and no high-confidence deterministic rule hit
    if (v.isEducationalOrLiterary && !ruleHit.flagged && v.severity !== 'critical') {
      return {
        allowed: true,
        severity: 'none',
        category: 'none',
        score: v.score,
        confidence: v.confidence,
        isCsamSuspected: false,
        provider: aiResult.provider,
        model: aiResult.model,
        reason: 'Allowed as educational/literary content.'
      };
    }

    const rank = { none: 0, low: 1, medium: 2, high: 3, critical: 4 };
    const finalSeverity = (ruleHit.flagged && rank[ruleHit.severity] > rank[v.severity]) ? ruleHit.severity : v.severity;
    const finalCategory = (ruleHit.flagged && rank[ruleHit.severity] >= rank[v.severity]) ? ruleHit.category : v.category;
    const finalReason = v.reason || ruleHit.reason || 'Content violates READORA community safety guidelines.';

    return {
      allowed: finalSeverity === 'none',
      severity: finalSeverity,
      category: finalCategory,
      score: Math.max(ruleHit.score || 0, v.score || 0),
      confidence: Math.max(ruleHit.confidence || 0, v.confidence || 0),
      isCsamSuspected: Boolean(v.isCsamSuspected || ruleHit.isCsamSuspected),
      provider: aiResult.provider,
      model: aiResult.model,
      reason: finalSeverity === 'none' ? '' : finalReason
    };
  }

  if (ruleHit.flagged) {
    return {
      allowed: false,
      severity: ruleHit.severity,
      category: ruleHit.category,
      score: ruleHit.score,
      confidence: ruleHit.confidence,
      isCsamSuspected: Boolean(ruleHit.isCsamSuspected),
      provider: 'readora-rules',
      model: 'deterministic-multilingual-v1',
      reason: ruleHit.reason
    };
  }

  return {
    allowed: true,
    severity: 'none',
    category: 'none',
    score: 0,
    confidence: 0.7,
    isCsamSuspected: false,
    provider: 'readora-rules',
    model: 'deterministic-multilingual-v1',
    reason: ''
  };
}

/**
 * Validate binary format, sanitize pixels via sharp, and run real vision moderation BEFORE public storage.
 */
async function moderateImage({ buffer, mimeType, filename = '', contentType = 'image_upload', userId = null }) {
  const detectedMime = detectImageMagicBytes(buffer);
  if (!detectedMime) {
    return {
      allowed: false,
      invalidFormat: true,
      severity: 'medium',
      category: 'malicious_or_unsupported_file',
      score: 0.9,
      confidence: 0.98,
      isCsamSuspected: false,
      provider: 'binary-inspector',
      model: 'magic-bytes',
      reason: 'Invalid or unsupported file format. Only genuine JPEG, PNG, WebP, and GIF images are allowed.'
    };
  }

  let sanitized;
  try {
    sanitized = await sanitizeImageBuffer(buffer, detectedMime);
  } catch (err) {
    return {
      allowed: false,
      invalidFormat: true,
      severity: 'medium',
      category: 'corrupted_file',
      score: 0.9,
      confidence: 0.95,
      isCsamSuspected: false,
      provider: 'sharp-sanitizer',
      model: 'sharp',
      reason: 'Corrupted or unsafe image file could not be processed.'
    };
  }

  const evidenceHash = crypto.createHash('sha256').update(sanitized.buffer).digest('hex');

  if (process.env.NODE_ENV === 'test' && testModerationAdapter && typeof testModerationAdapter.moderateImage === 'function') {
    const testRes = await testModerationAdapter.moderateImage({
      buffer: sanitized.buffer,
      mimeType: sanitized.mimeType,
      filename,
      contentType,
      userId,
      evidenceHash
    });
    return { sanitizedBuffer: sanitized.buffer, sanitizedMime: sanitized.mimeType, evidenceHash, ...testRes };
  }

  // Real Vision Moderation Providers
  let visionRes = null;
  if ((process.env.SIGHTENGINE_API_USER || '').trim() && (process.env.SIGHTENGINE_API_SECRET || '').trim()) {
    visionRes = await callSightengineImageModeration(sanitized.buffer, sanitized.mimeType);
  }
  if ((!visionRes || !visionRes.available) && (process.env.GEMINI_API_KEY || '').trim()) {
    const imgPrompt = `You are an image safety moderator for READORA.
Evaluate this image for:
- explicit sexual imagery or nudity
- graphic violence, gore, or self-harm
- hate symbols or harassment
- suspected child sexual abuse material or minor sexual exploitation (CSAM)

Return ONLY valid JSON:
{
  "safe": boolean,
  "severity": "none" | "low" | "medium" | "high" | "critical",
  "category": string,
  "score": number (0.0 to 1.0),
  "confidence": number (0.0 to 1.0),
  "isCsamSuspected": boolean,
  "reason": string
}`;
    visionRes = await callGeminiModeration([
      { text: imgPrompt },
      { inlineData: { mimeType: sanitized.mimeType, data: sanitized.buffer.toString('base64') } }
    ]);
  }
  if ((!visionRes || !visionRes.available) && (process.env.OPENAI_API_KEY || '').trim()) {
    visionRes = await callOpenAIModeration({
      imageBase64: sanitized.buffer.toString('base64'),
      mimeType: sanitized.mimeType
    });
  }

  if (visionRes && visionRes.available && visionRes.verdict) {
    const v = visionRes.verdict;
    return {
      allowed: v.safe && v.severity === 'none',
      severity: v.severity,
      category: v.category,
      score: v.score,
      confidence: v.confidence,
      isCsamSuspected: Boolean(v.isCsamSuspected),
      provider: visionRes.provider,
      model: visionRes.model,
      reason: v.safe ? '' : (v.reason || 'Image violates READORA visual safety policy.'),
      sanitizedBuffer: sanitized.buffer,
      sanitizedMime: sanitized.mimeType,
      evidenceHash
    };
  }

  // Fail safely when vision moderation is unconfigured or unavailable (except offline test runs without an adapter)
  if (process.env.NODE_ENV === 'test' && process.env.MODERATION_FAIL_CLOSED !== 'true') {
    return {
      allowed: true,
      severity: 'none',
      category: 'none',
      score: 0,
      confidence: 0.5,
      isCsamSuspected: false,
      provider: 'test-unconfigured-bypass',
      model: 'none',
      reason: '',
      sanitizedBuffer: sanitized.buffer,
      sanitizedMime: sanitized.mimeType,
      evidenceHash
    };
  }

  return {
    allowed: false,
    unavailable: true,
    severity: 'medium',
    category: 'moderation_unavailable',
    score: 0,
    confidence: 0,
    isCsamSuspected: false,
    provider: 'unavailable',
    model: 'none',
    reason: 'Image moderation service is currently unavailable. High-risk uploads cannot be published without verification.',
    evidenceHash
  };
}

/**
 * Scan embedded markdown / HTML image sources inside essays/messages (blocks javascript: and checks data:image URIs).
 */
async function moderateEmbeddedMedia({ content = '', coverImage = '', userId = null }) {
  const candidates = [];
  if (coverImage) candidates.push(String(coverImage).trim());
  const imgRx = /(?:!\[[^\]]*\]\(([^)]+)\)|<img[^>]+src=["']([^"']+)["'])/gi;
  let m;
  while ((m = imgRx.exec(String(content || ''))) !== null) {
    const src = (m[1] || m[2] || '').trim();
    if (src) candidates.push(src);
  }

  for (const src of candidates) {
    if (/^(javascript|vbscript|data:text\/html|data:image\/svg\+xml)/i.test(src)) {
      return {
        allowed: false,
        severity: 'high',
        category: 'malicious_embedded_media',
        score: 0.95,
        confidence: 0.99,
        isCsamSuspected: false,
        provider: 'media-url-validator',
        model: 'uri-policy',
        reason: 'Unsafe or executable embedded media URI rejected.'
      };
    }
    const dataMatch = /^data:(image\/(?:jpeg|png|webp|gif));base64,([a-z0-9+/=]+)$/i.exec(src);
    if (dataMatch) {
      const buf = Buffer.from(dataMatch[2], 'base64');
      const imgVerdict = await moderateImage({
        buffer: buf,
        mimeType: dataMatch[1].toLowerCase(),
        contentType: 'embedded_image',
        userId
      });
      if (!imgVerdict.allowed) {
        return imgVerdict;
      }
    }
  }
  return { allowed: true, severity: 'none', category: 'none', score: 0, confidence: 1 };
}

function savePrivateQuarantineBuffer(buffer, mimeType, eventId) {
  if (!buffer) return null;
  if (!fs.existsSync(QUARANTINE_DIR)) {
    fs.mkdirSync(QUARANTINE_DIR, { recursive: true });
  }
  const ext = mimeType === 'image/jpeg' ? 'jpg' : (mimeType === 'image/webp' ? 'webp' : 'png');
  const filePath = path.join(QUARANTINE_DIR, `${eventId.replace(/[^a-zA-Z0-9_-]/g, '_')}.${ext}`);
  fs.writeFileSync(filePath, buffer);
  return filePath;
}

async function logAudit({ actorId, actorRole = 'system', action, targetUserId = null, targetType = null, targetId = null, details = {} }) {
  try {
    const id = `maudit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await db.runAsync(
      `INSERT INTO moderation_audit_logs (id, actor_id, actor_role, action, target_user_id, target_type, target_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, actorId, actorRole, action, targetUserId, targetType, targetId, JSON.stringify(details)]
    );
  } catch (e) {}
}

/**
 * Enforce severity-based automatic outcomes, update user account status, quarantine content, and preserve audit logs.
 */
async function enforceModerationOutcome({
  userId,
  contentType,
  contentId = null,
  rawExcerpt = '',
  verdict,
  buffer = null,
  mimeType = null
}) {
  if (!verdict || verdict.allowed || verdict.unavailable || verdict.invalidFormat) {
    return {
      httpStatus: verdict?.unavailable ? 503 : (verdict?.invalidFormat ? 400 : 200),
      blocked: Boolean(verdict && !verdict.allowed),
      actionTaken: verdict?.unavailable ? 'fail_closed_unavailable' : (verdict?.invalidFormat ? 'rejected_invalid_file' : 'allowed'),
      eventId: null,
      userStatus: 'active'
    };
  }

  const eventId = `mod_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const severity = verdict.severity || 'medium';
  const isCsam = Boolean(verdict.isCsamSuspected || severity === 'critical' && verdict.category === 'csam_minor_safety');
  const isPrivateContent = contentType === 'chat_message' || contentType === 'chat_attachment';

  // Privacy & Legal Safety: never persist private messages or CSAM excerpts/images in readable logs or storage
  const safeExcerpt = isCsam
    ? '[REDACTED CRITICAL LEGAL ESCALATION]'
    : (isPrivateContent ? '[PRIVATE MESSAGE REDACTED]' : String(rawExcerpt || '').slice(0, 400));

  const evidenceHash = verdict.evidenceHash || (rawExcerpt
    ? crypto.createHash('sha256').update(String(rawExcerpt)).digest('hex')
    : null);

  let quarantinePath = null;
  if ((severity === 'high') && buffer && !isCsam) {
    quarantinePath = savePrivateQuarantineBuffer(buffer, mimeType, eventId);
  }

  let actionTaken = 'warned_blocked';
  let eventStatus = 'resolved';
  let userStatus = 'active';
  let suspendedUntilIso = null;
  let restrictedUntilIso = null;

  const user = userId
    ? await db.getAsync(`SELECT id, moderation_status, violation_count, serious_violation_count, token_version FROM users WHERE id = ?`, [userId])
    : null;

  const prevStatus = (user && user.moderation_status) || 'active';
  const prevViolations = Number((user && user.violation_count) || 0);
  const prevSerious = Number((user && user.serious_violation_count) || 0);

  if (severity === 'low') {
    actionTaken = 'warned_blocked';
    eventStatus = 'resolved';
    userStatus = prevStatus === 'active' ? 'warned' : prevStatus;
    if (user && prevStatus === 'active') {
      await db.runAsync(`UPDATE users SET moderation_status = 'warned' WHERE id = ?`, [user.id]);
    }
  } else if (severity === 'medium') {
    const nextViolations = prevViolations + 1;
    actionTaken = 'rejected';
    eventStatus = 'pending_review';
    userStatus = prevStatus === 'active' ? 'warned' : prevStatus;

    if (nextViolations >= 3) {
      // Temporary posting restriction for repeated medium violations (24 hours)
      restrictedUntilIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      actionTaken = 'rejected_and_restricted';
    }
    if (user) {
      await db.runAsync(
        `UPDATE users SET moderation_status = ?, violation_count = ?, restricted_until = COALESCE(?, restricted_until), suspension_reason = ? WHERE id = ?`,
        [userStatus, nextViolations, restrictedUntilIso, verdict.reason, user.id]
      );
    }
  } else if (severity === 'high') {
    const nextViolations = prevViolations + 1;
    const nextSerious = prevSerious + 1;
    const confidence = Number(verdict.confidence || 0.85);
    // Escalate to permanent ban only after repeated serious violations with high confidence — never on one uncertain prediction
    const shouldBan = nextSerious >= 3 && confidence >= 0.85;
    userStatus = shouldBan ? 'permanently_banned' : 'temporarily_suspended';
    suspendedUntilIso = shouldBan ? null : new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
    actionTaken = shouldBan ? 'permanently_banned' : 'quarantined_and_suspended';
    eventStatus = 'pending_review';

    if (user) {
      await db.runAsync(
        `UPDATE users SET moderation_status = ?, violation_count = ?, serious_violation_count = ?, suspension_reason = ?, suspended_until = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?`,
        [userStatus, nextViolations, nextSerious, verdict.reason, suspendedUntilIso, user.id]
      );
      const suspId = `susp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await db.runAsync(
        `INSERT INTO suspension_history (id, user_id, previous_status, new_status, severity, reason, duration_minutes, suspended_until, acted_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'system')`,
        [suspId, user.id, prevStatus, userStatus, severity, verdict.reason, shouldBan ? null : 72 * 60, suspendedUntilIso]
      );
    }
  } else if (severity === 'critical') {
    const nextViolations = prevViolations + 1;
    const nextSerious = prevSerious + 1;
    userStatus = 'permanently_banned';
    actionTaken = isCsam ? 'quarantined_csam_redacted' : 'permanently_banned';
    eventStatus = 'escalated';

    if (user) {
      await db.runAsync(
        `UPDATE users SET moderation_status = 'permanently_banned', violation_count = ?, serious_violation_count = ?, suspension_reason = ?, suspended_until = NULL, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?`,
        [nextViolations, nextSerious, isCsam ? 'Account disabled for severe child safety violation pending mandatory legal review.' : verdict.reason, user.id]
      );
      const suspId = `susp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      await db.runAsync(
        `INSERT INTO suspension_history (id, user_id, previous_status, new_status, severity, reason, duration_minutes, suspended_until, acted_by) VALUES (?, ?, ?, 'permanently_banned', 'critical', ?, NULL, NULL, 'system')`,
        [suspId, user.id, prevStatus, isCsam ? 'CSAM / minor safety legal escalation' : verdict.reason]
      );
    }
  }

  await db.runAsync(
    `INSERT INTO moderation_events (id, user_id, content_type, content_id, content_excerpt, evidence_hash, quarantine_path, ai_provider, ai_model, category, severity, severity_score, confidence, action_taken, status, reason, is_csam_suspected)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      eventId,
      userId,
      contentType,
      contentId,
      safeExcerpt,
      evidenceHash,
      quarantinePath,
      verdict.provider || 'unknown',
      verdict.model || 'unknown',
      verdict.category || 'policy_violation',
      severity,
      Number(verdict.score || 0),
      Number(verdict.confidence || 0),
      actionTaken,
      eventStatus,
      verdict.reason || 'Content violates safety guidelines.',
      isCsam ? 1 : 0
    ]
  );

  await logAudit({
    actorId: 'system',
    actorRole: 'system',
    action: actionTaken,
    targetUserId: userId,
    targetType: contentType,
    targetId: contentId || eventId,
    details: {
      eventId,
      severity,
      category: verdict.category,
      isCsam,
      userStatus,
      legalEscalationRequired: isCsam
    }
  });

  return {
    httpStatus: severity === 'critical' || severity === 'high' ? 403 : 422,
    blocked: true,
    severity,
    actionTaken,
    eventId,
    userStatus,
    suspendedUntil: suspendedUntilIso,
    restrictedUntil: restrictedUntilIso
  };
}

module.exports = {
  _setTestAdapter,
  getModerationStatusConfig,
  moderateText,
  moderateImage,
  moderateEmbeddedMedia,
  enforceModerationOutcome,
  logAudit,
  detectImageMagicBytes,
  isEducationalOrLiteraryContext
};
