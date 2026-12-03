import type { ChatMessage } from '../types';

export type CustomerTypeTag =
  | 'Homeowner'
  | 'Interior Designer'
  | 'Architect'
  | 'Turnkey'
  | 'Constructor';

export interface CustomerTypePrediction {
  predicted: CustomerTypeTag;
  score: number;
  confidencePct: number;
  reasons: string[];
}

interface KeywordRule {
  term: string;
  weight: number;
  regex?: RegExp;
}

const ROLE_RULES: Record<CustomerTypeTag, KeywordRule[]> = {
  'Interior Designer': [
    { term: 'อินทีเรีย', weight: 3 },
    { term: 'ดีไซเนอร์', weight: 3 },
    { term: 'interior', weight: 3 },
    { term: 'designer', weight: 3 },
    { term: 'moodboard', weight: 3, regex: /mood\s*board/i },
    { term: '3d', weight: 3, regex: /(?:^|[^a-z0-9])3d(?:[^a-z0-9]|$)/i },
    { term: 'sketchup', weight: 3 },
    { term: 'texture', weight: 3 },
    { term: 'catalog', weight: 3, regex: /catalog(?:ue)?|แคตตาล็อก/i },
    { term: 'สเปค', weight: 3, regex: /สเป[คก]/i },
    { term: 'ให้ลูกค้า', weight: 3, regex: /ให้ลูกค้า|ของลูกค้า|หน้างานลูกค้า/i },
    { term: 'studio', weight: 2 },
    { term: 'sample', weight: 2 },
    { term: 'ตัวอย่าง', weight: 2 },
  ],
  Architect: [
    { term: 'สถาปนิก', weight: 3 },
    { term: 'architect', weight: 3 },
    { term: 'boq', weight: 3, regex: /\bboq\b/i },
    { term: 'drawing', weight: 3 },
    { term: 'แบบแปลน', weight: 3, regex: /แบบแปลน|แบบก่อสร้าง|ถอดแบบ/i },
    { term: 'cad/dwg', weight: 3, regex: /\b(?:cad|dwg|bim|revit)\b/i },
    { term: 'spec', weight: 2, regex: /\bspec\b/i },
  ],
  Turnkey: [
    { term: 'turnkey', weight: 3, regex: /turn\s*key/i },
    { term: 'เหมาออกแบบ', weight: 3 },
    { term: 'ออกแบบพร้อมติดตั้ง', weight: 3, regex: /ออกแบบพร้อม(?:ติดตั้ง|ทำ)/i },
    { term: 'fit-out', weight: 3, regex: /fit[\s-]*out/i },
    { term: 'ครบวงจร', weight: 3 },
  ],
  Constructor: [
    { term: 'ผู้รับเหมา', weight: 3, regex: /ผู้รับเหมา|รับเหมา/i },
    { term: 'ราคาช่าง/ส่ง', weight: 3, regex: /ราคาช่าง|ราคาส่ง/i },
    { term: 'contractor', weight: 3, regex: /contractor|constructor/i },
    { term: 'หน้างาน', weight: 3 },
    { term: 'ตร.ม.', weight: 3, regex: /ตารางเมตร|ตร\.?\s*ม\.?|\bsqm\b/i },
    { term: 'ติดตั้ง', weight: 2 },
    { term: 'ช่าง', weight: 2 },
    { term: 'โครงการ', weight: 2, regex: /โครงการ|โปรเจค|\bproject\b/i },
  ],
  Homeowner: [
    { term: 'บ้านตัวเอง', weight: 3, regex: /บ้านตัวเอง|บ้านผม|บ้านหนู|บ้านเรา|ที่บ้าน/i },
    { term: 'แต่งบ้าน', weight: 3, regex: /แต่งบ้าน|ทำบ้าน/i },
    { term: 'homeowner', weight: 3, regex: /homeowner|my home|my house|my condo/i },
    { term: 'คอนโด', weight: 2 },
    { term: 'ห้องนอน/นั่งเล่น', weight: 2, regex: /ห้องนอน|ห้องนั่งเล่น|ห้องรับแขก|ห้องครัว|ห้องน้ำ/i },
    { term: 'ทาวน์โฮม', weight: 2 },
    { term: 'บ้าน', weight: 2 },
  ],
};

/**
 * Predicts customer type from customer-authored text messages using weighted keyword rules.
 * Returns null when there isn't enough signal yet (score < 2).
 */
export function predictCustomerTypeFromMessages(
  messages: ChatMessage[]
): CustomerTypePrediction | null {
  const customerText = messages
    .filter((m) => m.sender_type === 'customer' && m.message_type === 'text' && m.content)
    .map((m) => m.content)
    .join(' ')
    .trim();

  if (!customerText) return null;
  const lower = customerText.toLowerCase();

  let bestRole: CustomerTypeTag | null = null;
  let bestScore = 0;
  let bestReasons: string[] = [];
  let totalScore = 0;

  for (const role of Object.keys(ROLE_RULES) as CustomerTypeTag[]) {
    let score = 0;
    const reasons: string[] = [];
    for (const rule of ROLE_RULES[role]) {
      const matched = rule.regex ? rule.regex.test(customerText) : lower.includes(rule.term);
      if (matched) {
        score += rule.weight;
        reasons.push(rule.term);
      }
    }
    totalScore += score;
    if (score > bestScore) {
      bestScore = score;
      bestRole = role;
      bestReasons = reasons;
    }
  }

  if (!bestRole || bestScore < 2) return null;

  const dominance = totalScore > 0 ? bestScore / totalScore : 1;
  const confidencePct = Math.min(95, Math.max(50, Math.round(dominance * 70 + Math.min(bestScore, 6) * 4)));

  return {
    predicted: bestRole,
    score: bestScore,
    confidencePct,
    reasons: bestReasons.slice(0, 3),
  };
}
