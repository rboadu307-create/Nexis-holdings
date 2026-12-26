// ===================================================================
// data.js : ALL the fake (demo) data lives here.
// When you have a real backend, replace these values with data
// loaded from your server. The rest of the code won't need to change.
// ===================================================================

const DATA = {
  referLink: 'https://example.com/register?ref=DEMO123',

  team: [
    { id: 'u***42', joined: '2026-11-02', status: 'Active' },
    { id: 'u***17', joined: '2026-11-09', status: 'Active' },
    { id: 'u***88', joined: '2026-11-21', status: 'Pending' },
  ],
  teamActivity: [
    { date: '2026-11-21', text: 'u***88 joined using your link',        type: 'join' },
    { date: '2026-11-12', text: 'u***17 completed identity verification', type: 'kyc' },
    { date: '2026-11-09', text: 'u***17 joined using your link',        type: 'join' },
    { date: '2026-11-04', text: 'u***42 completed identity verification', type: 'kyc' },
    { date: '2026-11-02', text: 'u***42 joined using your link',        type: 'join' },
  ],

  faq: [
    { q: 'How does Nexis Holdings work?', a: 'Replace this with a plain description of your product and fees.' },
    { q: 'How do I deposit?',  a: 'Describe supported networks, minimum amounts and confirmation times.' },
    { q: 'How do I withdraw?', a: 'Describe verification steps, limits, fees and processing times.' },
    { q: 'What are the risks?', a: 'Digital assets can lose value quickly. Past performance does not guarantee future results. Only use funds you can afford to lose.' },
  ],
};

// -------------------------------------------------------------------
// Fake market prices. This function makes a repeatable "random" price
// history so the charts look the same every time you reload.
// NOT real prices. Replace with a licensed market-data provider.
// -------------------------------------------------------------------

// Currency used for market prices. The rate converts sample prices; fixed
// crypto quotes below are already in cedis.
const CURRENCY = { symbol: 'GH₵', code: 'GHS', usdRate: 12 };

function makeAsset(symbol, name, startUsd, volatility, seed, fixedPrice) {
  const start = startUsd * CURRENCY.usdRate;   // convert the USD sample price to cedis
  let x = seed;
  const random = () => (x = (x * 9301 + 49297) % 233280) / 233280;

  const history = [start];
  for (let i = 1; i < 24; i++) {
    history.push(history[i - 1] * (1 + (random() - 0.5) * volatility));
  }
  if (fixedPrice !== undefined) {
    const scale = fixedPrice / history[history.length - 1];
    for (let i = 0; i < history.length; i++) history[i] *= scale;
  }
  const price  = history[history.length - 1];
  const change = ((price - history[0]) / history[0]) * 100; // % change over the period
  return { symbol, name, price, change, history };
}

DATA.markets = {
  crypto: [
    makeAsset('BTC',  'Bitcoin',   97000, 0.02, 11, 700),
    makeAsset('ETH',  'Ethereum',   3400, 0.03, 23, 500),
    makeAsset('BNB',  'BNB',         620, 0.03, 37, 300),
    makeAsset('SOL',  'Solana',      190, 0.05, 41, 50),
    makeAsset('XRP',  'XRP',         2.3, 0.05, 53, 250),
    makeAsset('TRX',  'TRON',       0.26, 0.04, 67),
    makeAsset('DOGE', 'Dogecoin',   0.38, 0.06, 79),
    makeAsset('ADA',  'Cardano',    0.95, 0.05, 83, 100),
  ],
  stocks: [
    makeAsset('AAPL',  'Apple Inc.',      230, 0.012, 101),
    makeAsset('AMZN',  'Amazon.com Inc.', 215, 0.015, 113),
    makeAsset('MSFT',  'Microsoft Corp.', 430, 0.012, 127),
    makeAsset('GOOGL', 'Alphabet Inc.',   175, 0.014, 131),
    makeAsset('NVDA',  'NVIDIA Corp.',    140, 0.03,  149),
    makeAsset('TSLA',  'Tesla Inc.',      340, 0.035, 157),
    makeAsset('META',  'Meta Platforms',  590, 0.018, 163),
  ],
};

if (typeof module !== 'undefined') module.exports = { DATA, CURRENCY };