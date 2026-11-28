'use strict';
// Prosty limiter „okno przesuwne” w pamięci: limit zdarzeń na klucz (np. IP) w oknie czasu.
function createLimiter({ limit, windowMs, now = () => Date.now() }) {
  const hits = new Map(); // klucz → tablica znaczników czasu

  function prune(key, t) {
    const arr = hits.get(key);
    if (!arr) return [];
    const fresh = arr.filter((x) => t - x < windowMs);
    if (fresh.length) hits.set(key, fresh); else hits.delete(key);
    return fresh;
  }

  return {
    // true = wolno; false = przekroczono limit. Liczy próbę tylko gdy wolno.
    take(key) {
      const t = now();
      const arr = prune(key, t);
      if (arr.length >= limit) return false;
      arr.push(t);
      hits.set(key, arr);
      return true;
    },
    reset(key) { hits.delete(key); },
    // Oddaje ostatnią próbę (np. gdy operacja i tak się nie udała z innego powodu).
    untake(key) { const arr = hits.get(key); if (arr && arr.length) arr.pop(); },
    // Okresowe sprzątanie, żeby mapa nie rosła.
    sweep() { const t = now(); for (const k of [...hits.keys()]) prune(k, t); },
  };
}

module.exports = { createLimiter };
