const PRIORITY_RANK = {
  high: 3,
  medium: 2,
  low: 1,
};

const DEFAULT_MERGE_WINDOW_SECONDS = 5;

function compareTickets(a, b) {
  const rankDiff =
    (PRIORITY_RANK[b.priority] ?? 0) - (PRIORITY_RANK[a.priority] ?? 0);
  if (rankDiff !== 0) return rankDiff;
  if (a.timestampSeconds !== b.timestampSeconds) {
    return a.timestampSeconds - b.timestampSeconds;
  }
  return a.seq - b.seq;
}

export function formatSeconds(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

/**
 * Central priority-ordered, 5-second window-deduplicated clarification queue
 * (restored from PR #1 / commit 4f3ab77 and extended with serialization support).
 * Merges nearby doubts from visual, speech, gesture, and timeline analyzers.
 */
export class ClarificationQueue {
  constructor({ mergeWindowSeconds = DEFAULT_MERGE_WINDOW_SECONDS } = {}) {
    this.mergeWindowSeconds = mergeWindowSeconds;
    this.heap = [];
    this.byId = new Map();
    this.seqCounter = 0;
  }

  /** Hydrates a ClarificationQueue from persisted serialized tickets. */
  static fromArray(tickets = [], options = {}) {
    const queue = new ClarificationQueue(options);
    if (!Array.isArray(tickets)) return queue;

    for (const raw of tickets) {
      if (!raw || !raw.id || !raw.question) continue;
      const seq = Number.isInteger(raw.seq) ? raw.seq : ++queue.seqCounter;
      if (seq > queue.seqCounter) queue.seqCounter = seq;

      const safeTimestamp = Math.max(0, Number(raw.timestampSeconds) || 0);
      const ticket = {
        id: String(raw.id),
        seq,
        sources: Array.isArray(raw.sources) && raw.sources.length > 0
          ? [...raw.sources]
          : ['visual'],
        field: raw.field || 'general',
        confidence: raw.confidence || 'low',
        priority: PRIORITY_RANK[raw.priority] ? raw.priority : 'medium',
        timestampSeconds: safeTimestamp,
        timestampFormatted: raw.timestampFormatted || formatSeconds(safeTimestamp),
        question: String(raw.question).trim(),
        reasons: Array.isArray(raw.reasons) ? [...raw.reasons] : [],
        imageRef: raw.imageRef || null,
        metadata: raw.metadata && typeof raw.metadata === 'object' ? { ...raw.metadata } : {},
        resolved: Boolean(raw.resolved),
        answer: raw.answer ? String(raw.answer) : null,
        resolvedAt: raw.resolvedAt || null,
      };
      queue.byId.set(ticket.id, ticket);
      queue.heap.push(ticket);
    }

    queue.heap.sort(compareTickets);
    return queue;
  }

  /** Pushes a new doubt ticket or merges it into a matching unresolved ticket within the time window. */
  enqueue({
    source,
    field,
    confidence = 'low',
    priority = 'medium',
    timestampSeconds = 0,
    question,
    reason = '',
    imageRef = null,
    metadata = {},
  }) {
    if (!question || typeof question !== 'string' || !question.trim()) {
      return null;
    }

    const safeTimestamp = Math.max(0, Number(timestampSeconds) || 0);
    const normalizedPriority = PRIORITY_RANK[priority] ? priority : 'medium';

    const existing = this.#findMergeCandidate(
      field,
      safeTimestamp,
      source,
      metadata
    );

    if (existing) {
      this.#mergeTicket(existing, {
        source,
        confidence,
        priority: normalizedPriority,
        question: question.trim(),
        reason: String(reason || '').trim(),
        imageRef,
        metadata,
      });
      this.heap.sort(compareTickets);
      return existing;
    }

    const seq = ++this.seqCounter;
    const ticket = {
      id: `q-${seq}-${Math.floor(safeTimestamp)}`,
      seq,
      sources: [source || 'visual'],
      field: field || 'general',
      confidence,
      priority: normalizedPriority,
      timestampSeconds: safeTimestamp,
      timestampFormatted: formatSeconds(safeTimestamp),
      question: question.trim(),
      reasons: String(reason || '').trim() ? [String(reason).trim()] : [],
      imageRef,
      metadata: metadata && typeof metadata === 'object' ? { ...metadata } : {},
      resolved: false,
      answer: null,
      resolvedAt: null,
    };

    this.byId.set(ticket.id, ticket);
    this.heap.push(ticket);
    this.heap.sort(compareTickets);
    return ticket;
  }

  /** Returns the highest-priority unresolved ticket without removing it. */
  peek() {
    return this.heap.find((item) => !item.resolved) || null;
  }

  /** Returns the top k pending tickets in priority order. */
  getTopK(k = 4) {
    const limit = Math.max(1, Number(k) || 4);
    return this.heap.filter((item) => !item.resolved).slice(0, limit);
  }

  /** Marks a specific ticket resolved with the cook's answer. */
  resolve(ticketId, answer) {
    const ticket = this.byId.get(ticketId);
    if (!ticket) return null;

    const cleanAnswer = typeof answer === 'string' ? answer.trim() : '';
    if (!cleanAnswer) return null;

    ticket.resolved = true;
    ticket.answer = cleanAnswer;
    ticket.resolvedAt = new Date().toISOString();
    return ticket;
  }

  /** Returns total unresolved tickets currently waiting in the queue. */
  pendingCount() {
    let count = 0;
    for (const item of this.heap) {
      if (!item.resolved) count += 1;
    }
    return count;
  }

  /** Returns all tickets (pending + resolved) in priority order. */
  toArray() {
    return [...this.heap];
  }

  #findMergeCandidate(field, timestampSeconds, incomingSource, incomingMetadata = {}) {
    const incomingIng = String(incomingMetadata?.ingredient || '')
      .trim()
      .toLowerCase();

    return this.heap.find((item) => {
      if (item.resolved) return false;

      // Never ask twice about the exact same ingredient's quantity in the same session
      if (field === 'quantity' && incomingIng) {
        const existingIng = String(item.metadata?.ingredient || '')
          .trim()
          .toLowerCase();
        if (
          existingIng &&
          (existingIng === incomingIng ||
            existingIng.includes(incomingIng) ||
            incomingIng.includes(existingIng))
        ) {
          return true;
        }
      }

      const withinWindow =
        Math.abs(item.timestampSeconds - timestampSeconds) <=
        this.mergeWindowSeconds;
      if (!withinWindow) return false;
      // Merge same field or multi-source doubts at the exact same moment
      return item.field === field || !item.sources.includes(incomingSource);
    });
  }

  #mergeTicket(target, incoming) {
    if (incoming.source && !target.sources.includes(incoming.source)) {
      target.sources.push(incoming.source);
    }
    if (
      (PRIORITY_RANK[incoming.priority] ?? 0) >
      (PRIORITY_RANK[target.priority] ?? 0)
    ) {
      target.priority = incoming.priority;
      target.question = incoming.question;
    }
    if (incoming.reason && !target.reasons.includes(incoming.reason)) {
      target.reasons.push(incoming.reason);
    }
    if (!target.imageRef && incoming.imageRef) {
      target.imageRef = incoming.imageRef;
    }
    target.metadata = { ...target.metadata, ...incoming.metadata };
  }
}

/**
 * Pure mapper converting a PR #1 visual analysis result + optional context
 * into normalized clarification tickets for the central queue.
 */
export function extractTicketsFromObservation({
  analysis,
  timestampSeconds = 0,
  spokenText = '',
  gesture = '',
  imageRef = null,
}) {
  const tickets = [];
  const ingredients = Array.isArray(analysis?.ingredients)
    ? analysis.ingredients
    : [];

  for (const ing of ingredients) {
    if (ing.confidence === 'low' || !ing.estimatedQuantity) {
      tickets.push({
        source: 'visual',
        field: ing.estimatedQuantity ? 'ingredient' : 'quantity',
        confidence: ing.confidence || 'low',
        priority: ing.confidence === 'low' ? 'high' : 'medium',
        timestampSeconds,
        question:
          analysis.suggestedQuestion ||
          `At ${formatSeconds(timestampSeconds)}, how much ${ing.name} was added?`,
        reason:
          ing.notes ||
          `Uncertain ${ing.estimatedQuantity ? 'ingredient' : 'quantity'} for ${ing.name}`,
        imageRef,
        metadata: { ingredient: ing.name, spokenText, gesture },
      });
    }
  }

  const uncertainties = Array.isArray(analysis?.uncertainties)
    ? analysis.uncertainties
    : [];

  if (uncertainties.length > 0 && tickets.length === 0) {
    tickets.push({
      source: gesture && !spokenText ? 'gesture' : 'visual',
      field: 'clarity',
      confidence: 'low',
      priority: 'high',
      timestampSeconds,
      question:
        analysis.suggestedQuestion ||
        `At ${formatSeconds(timestampSeconds)}, could you clarify what was added or done in this step?`,
      reason: uncertainties.join('; '),
      imageRef,
      metadata: { spokenText, gesture },
    });
  }

  return tickets;
}

const VAGUE_SPEECH_PATTERNS = [
  { re: /थो[डड़]़?ा\s*सा/i, label: 'थोड़ा सा' },
  { re: /थो[डड़]़?ा/i, label: 'थोड़ा' },
  { re: /[जज़]़?रा\s*सा/i, label: 'ज़रा सा' },
  { re: /स्वादानुसार/i, label: 'स्वादानुसार' },
  { re: /जरूरत\s*के\s*हिसाब\s*से/i, label: 'जरूरत के हिसाब से' },
  { re: /\ba\s+little\b/i, label: 'a little' },
  { re: /\bsome\s+amount\b|\bsome\b/i, label: 'some' },
  { re: /\bto\s+taste\b/i, label: 'to taste' },
  { re: /\bas\s+(?:required|needed)\b/i, label: 'as required' },
];

/**
 * Converts autonomous Qwen3-VL observations, vague spoken transcript segments,
 * and recipe uncertainties from the current Strands pipeline into
 * ClarificationQueue tickets so low-confidence quantities and unclear steps
 * can be clarified after the cooking session.
 */
export function extractTicketsFromAutonomousSession({
  observations = [],
  recipe = null,
  transcriptSegments = [],
} = {}) {
  const tickets = [];

  for (const obs of observations || []) {
    if (!obs || obs.is_useful_recipe_stage === false) continue;

    const ts = Math.max(
      0,
      Number(obs.timestamp_start ?? obs.timestampSeconds ?? 0) || 0
    );
    const tsFmt = obs.timestamp_formatted || formatSeconds(ts);
    const imageFilename = obs.evidence_frames?.[0]?.filename || null;
    const spokenText = (obs.associated_transcripts || [])
      .map((t) => t?.text || '')
      .filter(Boolean)
      .join(' ');

    const quantities = Array.isArray(obs.quantities) ? obs.quantities : [];
    let addedForObs = false;

    for (const q of quantities) {
      const conf = String(q?.confidence || '').toLowerCase();
      const est = String(
        q?.approximate_estimate || q?.estimated_quantity || q?.estimate || ''
      ).trim();
      const hasUsefulPrediction =
        Boolean(est) && !/^(unknown|unclear|none|n\/a|null)$/i.test(est);
      const isUncertain =
        conf === 'low' ||
        conf === 'medium' ||
        !est ||
        /unknown|unclear|approx|vague/i.test(est);

      if (isUncertain) {
        const ingredient = q?.ingredient || obs.ingredients?.[0] || 'this ingredient';
        const question = hasUsefulPrediction
          ? `At ${tsFmt}, we estimated ${est} of ${ingredient} — is that right, or how much was added?`
          : `At ${tsFmt}, approximately how much ${ingredient} was added?`;
        tickets.push({
          source: spokenText ? 'speech' : 'visual',
          field: 'quantity',
          confidence: conf || 'low',
          priority: conf === 'low' ? 'high' : 'medium',
          timestampSeconds: ts,
          question,
          reason:
            q?.uncertainty_note ||
            q?.visual_evidence ||
            `Approximate or low-confidence quantity for ${ingredient}`,
          imageRef: imageFilename,
          metadata: {
            ingredient,
            predictedEstimate: hasUsefulPrediction ? est : null,
            spokenText,
            stageLabel: obs.stage_label || obs.cooking_stage || '',
            observationId: obs.observation_id || null,
          },
        });
        addedForObs = true;
      }
    }

    const notes = Array.isArray(obs.uncertainty_notes)
      ? obs.uncertainty_notes.filter((n) => typeof n === 'string' && n.trim())
      : [];

    if (notes.length > 0 && !addedForObs) {
      const firstNote = notes[0];
      const isGenericDisclaimer =
        /exact quantity not measurable|visual estimate based on|cannot be visually verified|not measurable/i.test(
          firstNote
        );
      const fallbackIng = obs.ingredients?.[0];
      if (!isGenericDisclaimer || fallbackIng) {
        tickets.push({
          source: 'visual',
          field: fallbackIng ? 'quantity' : 'clarity',
          confidence: 'low',
          priority: 'medium',
          timestampSeconds: ts,
          question: fallbackIng
            ? `At ${tsFmt}, approximately how much ${fallbackIng} was added?`
            : `At ${tsFmt}, could you confirm this step (${obs.stage_label || 'cooking step'})?`,
          reason: notes.join('; '),
          imageRef: imageFilename,
          metadata: {
            ingredient: fallbackIng || null,
            spokenText,
            stageLabel: obs.stage_label || obs.cooking_stage || '',
            observationId: obs.observation_id || null,
          },
        });
      }
    }
  }

  // Also detect vague quantity phrases directly from spoken transcript segments
  // (ensures speech doubts enter the ClarificationQueue even when camera is covered/off)
  for (const seg of transcriptSegments || []) {
    const text = String(seg?.text || '').trim();
    if (!text) continue;
    const matched = VAGUE_SPEECH_PATTERNS.find((p) => p.re.test(text));
    if (!matched) continue;

    const ts = Math.max(
      0,
      Number(seg.startTime ?? seg.timestampSeconds ?? 0) || 0
    );
    const tsFmt = seg.timestampFormatted || formatSeconds(ts);

    tickets.push({
      source: 'speech',
      field: 'quantity',
      confidence: 'low',
      priority: 'high',
      timestampSeconds: ts,
      question: `At ${tsFmt}, what exact amount is meant by "${matched.label}" in "${text}"?`,
      reason: `Vague spoken phrase "${matched.label}"`,
      imageRef: null,
      metadata: {
        phrase: matched.label,
        spokenText: text,
        segmentId: seg.id || null,
      },
    });
  }

  // Fallback: if observations & speech didn't yield tickets, check recipe-level uncertainties
  const recipeUncertainties = [
    ...(Array.isArray(recipe?.english?.uncertainties)
      ? recipe.english.uncertainties
      : []),
    ...(Array.isArray(recipe?.uncertainty_markers)
      ? recipe.uncertainty_markers.map((m) =>
          typeof m === 'string' ? m : m?.note || ''
        )
      : []),
  ]
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  if (tickets.length === 0 && recipeUncertainties.length > 0) {
    const seen = new Set();
    for (const note of recipeUncertainties) {
      const key = note.toLowerCase().slice(0, 48);
      if (seen.has(key)) continue;
      seen.add(key);
      tickets.push({
        source: 'recipe',
        field: 'clarity',
        confidence: 'low',
        priority: 'medium',
        timestampSeconds: 0,
        question: `Could you clarify: ${note}`,
        reason: note,
        imageRef: null,
        metadata: { fromRecipe: true },
      });
    }
  }

  return tickets;
}

const BILINGUAL_INGREDIENT_ALIASES = [
  ['ghee', 'घी', 'clarified butter'],
  ['sugar', 'चीनी', 'शक्कर', 'shakkar', 'cheeni'],
  ['milk', 'दूध', 'doodh'],
  ['carrot', 'carrots', 'गाजर', 'gajar'],
  ['salt', 'नमक', 'namak'],
  ['water', 'पानी', 'paani'],
  ['oil', 'तेल', 'tel'],
  ['cardamom', 'इलायची', 'elaichi'],
  ['mawa', 'khoya', 'मावा', 'खोया'],
  ['cream', 'क्रीम', 'मलाई', 'malai'],
  ['dry fruits', 'dry fruit', 'nuts', 'सूखे मेवे', 'मेवे', 'ड्राई फ्रूट्स', 'ड्राई नट्स'],
  ['raisins', 'किशमिश', 'किसमिस', 'kishmish'],
  ['cashew', 'cashews', 'काजू', 'kaju'],
  ['almond', 'almonds', 'बादाम', 'badam'],
  ['turmeric', 'हल्दी', 'haldi'],
  ['chilli', 'chili', 'मिर्च', 'लाल मिर्च', 'mirch'],
  ['cumin', 'जीरा', 'jeera'],
  ['ginger', 'अदरक', 'adrak'],
  ['garlic', 'लहसुन', 'lahsun'],
  ['onion', 'प्याज', 'प्याज़', 'pyaz'],
  ['tomato', 'टमाटर', 'tamatar'],
  ['coriander', 'धनिया', 'dhaniya'],
  ['flour', 'आटा', 'मैदा', 'बेसन', 'besan', 'atta'],
  ['butter', 'मक्खन', 'makkhan'],
  ['beetroot', 'चुकंदर', 'चुंकदर'],
];

function collectMatchTerms(ticket) {
  const rawTerms = new Set();
  const addText = (val) => {
    const clean = String(val || '').trim().toLowerCase();
    if (clean && clean.length >= 2) rawTerms.add(clean);
  };

  const explicitIngredient = String(ticket?.metadata?.ingredient || '').trim().toLowerCase();
  if (explicitIngredient) {
    // Match strictly this specific ingredient and its bilingual aliases (never other ingredients in spokenText)
    addText(explicitIngredient);
    for (const group of BILINGUAL_INGREDIENT_ALIASES) {
      if (group.some((alias) => explicitIngredient.includes(alias) || alias.includes(explicitIngredient))) {
        for (const alias of group) rawTerms.add(alias);
      }
    }
    return Array.from(rawTerms);
  }

  const combinedContext = `${ticket?.metadata?.spokenText || ''} ${ticket?.question || ''} ${(ticket?.reasons || []).join(' ')}`.toLowerCase();

  for (const group of BILINGUAL_INGREDIENT_ALIASES) {
    if (group.some((alias) => combinedContext.includes(alias))) {
      for (const alias of group) rawTerms.add(alias);
    }
  }

  return Array.from(rawTerms);
}

function ingredientMatches(ingredientName, terms) {
  const nameLower = String(ingredientName || '').trim().toLowerCase();
  if (!nameLower || terms.length === 0) return false;
  return terms.some((t) => nameLower.includes(t) || t.includes(nameLower));
}

const EN_TO_HI_MEASUREMENT_PHRASES = [
  [/\ba\s+little\s+bit\b/gi, 'थोड़ा सा'],
  [/\blittle\s+bit\b/gi, 'थोड़ा सा'],
  [/\ba\s+little\b/gi, 'थोड़ा सा'],
  [/\bsome\s+amount\b/gi, 'थोड़ा सा'],
  [/\bsome\b/gi, 'थोड़ा सा'],
  [/\blittle\b/gi, 'थोड़ा सा'],
  [/\bto\s+taste\b/gi, 'स्वादानुसार'],
  [/\bas\s+(?:needed|required)\b/gi, 'जरूरत के हिसाब से'],
  [/\btablespoons?\b|\btbsp\.?\b/gi, 'बड़ा चम्मच'],
  [/\bteaspoons?\b|\btsp\.?\b/gi, 'छोटा चम्मच'],
  [/\bspoons?\b/gi, 'चम्मच'],
  [/\bcups?\b/gi, 'कप'],
  [/\bkatoris?\b|\bbowls?\b/gi, 'कटोरी'],
  [/\bpinches?\b|\bpinch\b/gi, 'चुटकी'],
  [/\bglasses?\b|\bglass\b/gi, 'गिलास'],
  [/\bhandfuls?\b/gi, 'मुट्ठी'],
  [/\bpieces?\b/gi, 'टुकड़ा'],
  [/\bkilograms?\b|\bkg\b/gi, 'किलो'],
  [/\bgrams?\b|\bgram\b|\bgms?\b|\bgm\b/gi, 'ग्राम'],
  [/\bmilliliters?\b|\bmillilitres?\b|\bml\b/gi, 'मिली'],
  [/\bliters?\b|\blitres?\b/gi, 'लीटर'],
  [/\bminutes?\b|\bmins?\b|\bmin\b/gi, 'मिनट'],
  [/\bhalf\b/gi, '1/2'],
  [/\bquarter\b/gi, '1/4'],
  [/\bone\b/gi, '1'],
  [/\btwo\b/gi, '2'],
  [/\bthree\b/gi, '3'],
  [/\bfour\b/gi, '4'],
  [/\bfive\b/gi, '5'],
  [/\bsix\b/gi, '6'],
  [/\bseven\b/gi, '7'],
  [/\beight\b/gi, '8'],
  [/\bnine\b/gi, '9'],
  [/\bten\b/gi, '10'],
  [/\s+to\s+/gi, '–'],
  [/\bsmall\b/gi, 'छोटा'],
  [/\bmedium\b/gi, 'मध्यम'],
  [/\blarge\b|\bbig\b/gi, 'बड़ा'],
  [/\bwater\b/gi, 'पानी'],
  [/\bmilk\b/gi, 'दूध'],
  [/\bsugar\b/gi, 'चीनी'],
  [/\bghee\b/gi, 'घी'],
  [/\bsalt\b/gi, 'नमक'],
  [/\bcardamom\s+powder\b/gi, 'इलायची पाउडर'],
  [/\bcardamom\b/gi, 'इलायची'],
  [/\bginger\b/gi, 'अदरक'],
  [/\btea\s+leaves?\b/gi, 'चाय पत्ती'],
  [/\boil\b/gi, 'तेल'],
  [/\bof\b/gi, ''],
];

const HI_TO_EN_MEASUREMENT_PHRASES = [
  [/थो[डड़]़?ा\s*सा/gi, 'a little'],
  [/थो[डड़]़?ा/gi, 'a little'],
  [/[जज़]़?रा\s*सा/gi, 'a tiny bit'],
  [/स्वादानुसार/gi, 'to taste'],
  [/जरूरत\s*के\s*हिसाब\s*से/gi, 'as needed'],
  [/ब[डड़]़?े?\s*चम्मच|ब[डड़]़?ा\s*चम्मच/gi, 'tbsp'],
  [/छोटे?\s*चम्मच|छोटा\s*चम्मच/gi, 'tsp'],
  [/चम्मच/gi, 'spoon'],
  [/कटोरी/gi, 'katori'],
  [/कप/gi, 'cup'],
  [/चुटकी/gi, 'pinch'],
  [/गिलास/gi, 'glass'],
  [/मुट्ठी/gi, 'handful'],
  [/टुक[डड़]़?े|टुक[डड़]़?ा/gi, 'piece'],
  [/किलो/gi, 'kg'],
  [/ग्राम/gi, 'g'],
  [/मिली/gi, 'ml'],
  [/लीटर/gi, 'L'],
  [/मिनट/gi, 'min'],
  [/डे[डड़]़?/gi, '1.5'],
  [/ढाई/gi, '2.5'],
  [/आधा|आधी/gi, '1/2'],
  [/चौथाई/gi, '1/4'],
  [/एक/gi, '1'],
  [/दो/gi, '2'],
  [/तीन/gi, '3'],
  [/चार/gi, '4'],
  [/पा[ंँ]च/gi, '5'],
  [/छह/gi, '6'],
  [/सात/gi, '7'],
  [/आठ/gi, '8'],
  [/नौ/gi, '9'],
  [/दस/gi, '10'],
  [/\bhalf\b/gi, '1/2'],
  [/\bquarter\b/gi, '1/4'],
  [/\bone\b/gi, '1'],
  [/\btwo\b/gi, '2'],
  [/\bthree\b/gi, '3'],
  [/\bfour\b/gi, '4'],
  [/\bfive\b/gi, '5'],
  [/\bsix\b/gi, '6'],
  [/\bseven\b/gi, '7'],
  [/\beight\b/gi, '8'],
  [/\bnine\b/gi, '9'],
  [/\bten\b/gi, '10'],
  [/\s+to\s+/gi, '–'],
  [/पानी/gi, 'water'],
  [/दूध/gi, 'milk'],
  [/चीनी|शक्कर/gi, 'sugar'],
  [/घी/gi, 'ghee'],
  [/नमक/gi, 'salt'],
  [/इलायची\s*पाउडर/gi, 'cardamom powder'],
  [/इलायची/gi, 'cardamom'],
  [/अदरक/gi, 'ginger'],
];

const PURE_AFFIRMATIVE_RE =
  /^(?:yes|yeah|yep|yup|ok|okay|sure|right|correct|exact|exactly|haan|han|ji|ha|हां|हाँ|जी|सही|ठीक\s*है)[!.\s]*$/i;

const LEADING_FILLER_RE =
  /^(?:(?:yes|yeah|yep|yup|no|nope|ok|okay|sure|well|actually|right|correct|haan|han|ji|nahi|nahin|हां|हाँ|जी|नहीं|ठीक\s*है|बस|लगभग|करीब|i\s+think|it\s+was|it's|its|she\s+added|we\s+added|add|added|about|around|approx\.?|approximately|roughly|maybe|probably|just|only|like)\b[\s,.:;-]*)+/i;

const TRAILING_FILLER_RE =
  /[\s,.:;-]+(?:only|approx\.?|approximately|roughly|i\s+think|maybe|probably|right|ok|okay|please|bas|lagbhag|बस|लगभग)[!.\s]*$/i;

/**
 * Strips conversational wrappers ("yes half glass", "haan ji about 2 tbsp")
 * so the recipe card always displays a clean kitchen measurement rather than
 * raw chat phrasing. If the user simply confirms ("yes" / "haan"), falls back
 * to the AI's predicted estimate when available.
 */
export function cleanConversationalQuantity(answer, predictedEstimate = null) {
  const raw = String(answer || '').trim();
  if (!raw) return '';

  if (PURE_AFFIRMATIVE_RE.test(raw) && predictedEstimate) {
    return String(predictedEstimate).trim();
  }

  let cleaned = raw
    .replace(LEADING_FILLER_RE, '')
    .replace(TRAILING_FILLER_RE, '')
    .replace(/^[,.:;\-\s]+|[,.:;\-\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // If stripping removed everything (e.g. pure "yes" with no prediction), keep raw
  if (!cleaned) {
    return predictedEstimate ? String(predictedEstimate).trim() : raw;
  }

  return cleaned;
}

/**
 * Localizes a short clarification quantity answer into Hindi (for the Hindi recipe card)
 * or English (for the English recipe card) at $0.00 extra Bedrock cost.
 */
export function localizeQuantityAnswer(answer, targetLang, predictedEstimate = null) {
  let text = cleanConversationalQuantity(answer, predictedEstimate);
  if (!text) return text;

  const rules =
    targetLang === 'hindi'
      ? EN_TO_HI_MEASUREMENT_PHRASES
      : HI_TO_EN_MEASUREMENT_PHRASES;

  for (const [pattern, replacement] of rules) {
    text = text.replace(pattern, replacement);
  }

  return text.replace(/\s{2,}/g, ' ').trim();
}

/**
 * Deterministically adjusts a bilingual recipe (Hindi + English) using a resolved
 * follow-up clarification answer — instant and $0.00 extra Bedrock tokens.
 * Never mutates the original verbatim transcript or evidence.
 */
export function applyFollowUpAnswerToRecipe(recipe, ticket, answer) {
  if (!recipe || typeof recipe !== 'object') return recipe;
  const cleanAnswer = String(answer || '').trim();
  if (!cleanAnswer) return recipe;

  const updated = JSON.parse(JSON.stringify(recipe));
  const terms = collectMatchTerms(ticket);
  const tsLabel = ticket?.timestampFormatted || '';

  let matchedAnyIngredient = false;

  for (const langKey of ['hindi', 'english']) {
    const doc = updated[langKey];
    if (!doc || typeof doc !== 'object') continue;
    const localizedAnswer = localizeQuantityAnswer(
      cleanAnswer,
      langKey,
      ticket?.metadata?.predictedEstimate || null
    );

    // 1. Update matching ingredient quantity & mark as confirmed
    if (Array.isArray(doc.ingredients) && terms.length > 0) {
      for (const ing of doc.ingredients) {
        if (ingredientMatches(ing?.name, terms)) {
          ing.quantity = localizedAnswer;
          ing.confidence = 'confirmed';
          ing.clarified = true;
          matchedAnyIngredient = true;
        }
      }
    }

    // 2. Remove resolved items from Tracked Uncertainties
    if (Array.isArray(doc.uncertainties) && doc.uncertainties.length > 0) {
      const reasonLower = (ticket?.reasons || []).join(' ').toLowerCase();
      doc.uncertainties = doc.uncertainties.filter((note) => {
        const noteLower = String(note || '').toLowerCase();
        if (!noteLower) return false;
        if (reasonLower && noteLower.includes(reasonLower.slice(0, 24))) {
          return false;
        }
        if (terms.length > 0 && terms.some((t) => noteLower.includes(t))) {
          return false;
        }
        return true;
      });
    }

    // 3. If no specific ingredient matched, record the clarification in Tips so it still updates the card
    if (!matchedAnyIngredient) {
      if (!Array.isArray(doc.tips)) doc.tips = [];
      const prefix =
        langKey === 'hindi'
          ? tsLabel
            ? `पुष्ट जानकारी (${tsLabel}): `
            : 'पुष्ट जानकारी: '
          : tsLabel
            ? `Confirmed (${tsLabel}): `
            : 'Confirmed: ';
      const tipLine = `${prefix}${localizedAnswer}`;
      if (!doc.tips.includes(tipLine)) {
        doc.tips.push(tipLine);
      }
    }
  }

  return updated;
}
