import { parseMoneyToCents } from './money';

export type MathEvalResult =
  | { status: 'empty'; cents: null }
  | { status: 'pending'; cents: null }
  | { status: 'invalid'; cents: null }
  | { status: 'ok'; cents: number };

type Token =
  | { type: 'number'; raw: string; value: number }
  | { type: 'op'; op: '+' | '-' | '*' | '/' }
  | { type: 'lparen' }
  | { type: 'rparen' };

const OPERATOR_REGEX = /[+\-*xX×/:÷]/;

/**
 * Detecta si la expresión contiene al menos un operador matemático real
 * (y no es simplemente un número plano como "15.000" o "150,50").
 */
export function hasMathOperator(expr: string): boolean {
  return OPERATOR_REGEX.test(expr.trim());
}

/**
 * Formatea una expresión guardada para mostrarla de forma prolija en UI:
 * reemplaza * / x por × y : / / por ÷.
 */
export function formatExpressionForDisplay(expr: string): string {
  return expr
    .trim()
    .replace(/[*xX]/g, '×')
    .replace(/[:/]/g, '÷')
    .replace(/\s+/g, ' ');
}

/**
 * Indica si un fragmento numérico parece estar a medio escribir
 * (por ejemplo "150,", "15.000," o "1.250." / "1.250.00" mientras se tipea "1.250.000").
 */
function isPartialNumberToken(raw: string): boolean {
  if (!raw) return false;
  // Termina en coma o punto decimal/miles
  if (/^\d[\d.]*[.,]$/.test(raw)) return true;
  // Múltiples puntos de miles aún incompletos al final (ej. "1.250.0" o "1.250.00")
  if (/^\d{1,3}(\.\d{3})+\.\d{1,2}$/.test(raw)) return true;
  return false;
}

type TokenizeResult =
  | { ok: true; tokens: Token[] }
  | { ok: false; pending: boolean };

function tokenize(input: string): TokenizeResult {
  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Permitir signo $ opcional al inicio o justo antes de un número
    if (ch === '$') {
      i += 1;
      continue;
    }

    if (ch === '+') {
      tokens.push({ type: 'op', op: '+' });
      i += 1;
      continue;
    }

    if (ch === '-') {
      tokens.push({ type: 'op', op: '-' });
      i += 1;
      continue;
    }

    if (ch === '*' || ch === 'x' || ch === 'X' || ch === '×') {
      tokens.push({ type: 'op', op: '*' });
      i += 1;
      continue;
    }

    if (ch === '/' || ch === ':' || ch === '÷') {
      tokens.push({ type: 'op', op: '/' });
      i += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }

    if (/[0-9.,]/.test(ch)) {
      let end = i;
      while (end < input.length && /[0-9.,]/.test(input[end])) {
        end += 1;
      }
      const rawNum = input.slice(i, end);
      const cents = parseMoneyToCents(rawNum);

      if (cents === null) {
        // Si es el último token y está a medio escribir, marcar como pendiente
        const remaining = input.slice(end).trim();
        if (remaining === '' && isPartialNumberToken(rawNum)) {
          return { ok: false, pending: true };
        }
        return { ok: false, pending: false };
      }

      tokens.push({ type: 'number', raw: rawNum, value: cents / 100 });
      i = end;
      continue;
    }

    // Cualquier otro carácter es inválido
    return { ok: false, pending: false };
  }

  return { ok: true, tokens };
}

class ExpressionParser {
  private readonly tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    const token = this.tokens[this.pos];
    this.pos += 1;
    return token;
  }

  public parse(): { ok: true; value: number } | { ok: false; pending: boolean } {
    if (this.tokens.length === 0) {
      return { ok: false, pending: true };
    }

    const res = this.parseExpression();
    if (!res.ok) return res;

    if (this.pos < this.tokens.length) {
      return { ok: false, pending: false };
    }

    return res;
  }

  // expression := term (('+' | '-') term)*
  private parseExpression():
    | { ok: true; value: number }
    | { ok: false; pending: boolean } {
    const leftRes = this.parseTerm();
    if (!leftRes.ok) return leftRes;
    let value = leftRes.value;

    while (true) {
      const next = this.peek();
      if (!next || next.type !== 'op' || (next.op !== '+' && next.op !== '-')) {
        break;
      }
      this.consume();

      if (this.pos >= this.tokens.length) {
        return { ok: false, pending: true };
      }

      const rightRes = this.parseTerm();
      if (!rightRes.ok) return rightRes;

      value = next.op === '+' ? value + rightRes.value : value - rightRes.value;
    }

    return { ok: true, value };
  }

  // term := unary (('*' | '/') unary)*
  private parseTerm():
    | { ok: true; value: number }
    | { ok: false; pending: boolean } {
    const leftRes = this.parseUnary();
    if (!leftRes.ok) return leftRes;
    let value = leftRes.value;

    while (true) {
      const next = this.peek();
      if (!next || next.type !== 'op' || (next.op !== '*' && next.op !== '/')) {
        break;
      }
      this.consume();

      if (this.pos >= this.tokens.length) {
        return { ok: false, pending: true };
      }

      const rightRes = this.parseUnary();
      if (!rightRes.ok) return rightRes;

      if (next.op === '*') {
        value = value * rightRes.value;
      } else {
        if (rightRes.value === 0) {
          return { ok: false, pending: false };
        }
        value = value / rightRes.value;
      }
    }

    return { ok: true, value };
  }

  // unary := ('+' | '-') unary | primary
  private parseUnary():
    | { ok: true; value: number }
    | { ok: false; pending: boolean } {
    const next = this.peek();
    if (next && next.type === 'op' && (next.op === '+' || next.op === '-')) {
      this.consume();
      if (this.pos >= this.tokens.length) {
        return { ok: false, pending: true };
      }
      const operand = this.parseUnary();
      if (!operand.ok) return operand;
      return {
        ok: true,
        value: next.op === '-' ? -operand.value : operand.value,
      };
    }

    return this.parsePrimary();
  }

  // primary := NUMBER | '(' expression ')'
  private parsePrimary():
    | { ok: true; value: number }
    | { ok: false; pending: boolean } {
    const next = this.peek();
    if (!next) {
      return { ok: false, pending: true };
    }

    if (next.type === 'number') {
      this.consume();
      return { ok: true, value: next.value };
    }

    if (next.type === 'lparen') {
      this.consume();
      if (this.pos >= this.tokens.length) {
        return { ok: false, pending: true };
      }
      const inner = this.parseExpression();
      if (!inner.ok) return inner;

      const closing = this.peek();
      if (!closing) {
        // Paréntesis abierto sin cerrar todavía al final de la escritura
        return { ok: false, pending: true };
      }
      if (closing.type !== 'rparen') {
        return { ok: false, pending: false };
      }
      this.consume();
      return inner;
    }

    return { ok: false, pending: false };
  }
}

/**
 * Evalúa de forma segura una expresión aritmética en pesos y devuelve
 * centavos enteros recién al final del cálculo.
 * Nunca usa eval() ni new Function().
 */
export function evaluateMathExpression(raw: string): MathEvalResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { status: 'empty', cents: null };
  }

  // Si es solo "$" o espacios, tratar como pendiente
  if (trimmed === '$') {
    return { status: 'pending', cents: null };
  }

  // Atajo exacto sin punto flotante para números planos (sin operadores ni paréntesis)
  if (!/[+\-*xX×/:÷()]/.test(trimmed)) {
    const direct = parseMoneyToCents(trimmed);
    if (direct !== null) {
      return { status: 'ok', cents: direct };
    }
    const withoutCurrency = trimmed.replace(/^\$\s*/, '').replace(/\s+/g, '');
    if (isPartialNumberToken(withoutCurrency)) {
      return { status: 'pending', cents: null };
    }
    return { status: 'invalid', cents: null };
  }

  const tokenized = tokenize(trimmed);
  if (!tokenized.ok) {
    return tokenized.pending
      ? { status: 'pending', cents: null }
      : { status: 'invalid', cents: null };
  }

  const parser = new ExpressionParser(tokenized.tokens);
  const parsed = parser.parse();

  if (!parsed.ok) {
    return parsed.pending
      ? { status: 'pending', cents: null }
      : { status: 'invalid', cents: null };
  }

  if (!Number.isFinite(parsed.value) || parsed.value < -1e-9) {
    return { status: 'invalid', cents: null };
  }

  // Redondear a centavos recién al final (limpiando ruido de IEEE-754 con toPrecision(12))
  const cents =
    Math.abs(parsed.value) < 1e-9
      ? 0
      : Math.round(Number((parsed.value * 100).toPrecision(12)));

  if (!Number.isSafeInteger(cents) || cents < 0) {
    return { status: 'invalid', cents: null };
  }

  return { status: 'ok', cents };
}

/**
 * Detecta si la expresión tiene un '+' o '-' en el nivel superior (fuera de paréntesis).
 */
export function hasTopLevelAddSub(expr: string): boolean {
  let depth = 0;
  const trimmed = expr.trim();
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && (ch === '+' || ch === '-') && i > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Aplica un multiplicador (ej. "*1,1") envolviendo entre paréntesis
 * solo si la expresión tiene + o - a nivel superior.
 */
export function appendMultiplier(
  expr: string,
  factorText: string,
  fallbackFormatted: string
): string {
  const trimmed = expr.trim();
  if (!trimmed) return fallbackFormatted;

  const candidate = hasTopLevelAddSub(trimmed)
    ? `(${trimmed})*${factorText}`
    : `${trimmed}*${factorText}`;

  return candidate.length <= 100 ? candidate : fallbackFormatted;
}
