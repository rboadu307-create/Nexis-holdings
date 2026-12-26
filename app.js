// ===================================================================
// app.js : the behaviour of the site (what happens when you click).
// It reads the fake data from data.js and draws it into index.html.
// ===================================================================

// ---------- 1. SMALL HELPERS ----------------------------------------

// Shortcut: $('#id') finds one element, $$('.class') finds many.
const $  = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

// Turn special characters into safe text before putting them in HTML.
function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 1250 -> "1250.00"
const money = (n) => n.toFixed(2);

// Small message that appears for 1.8 seconds.
let toastTimer;
function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

// Copy text to the clipboard (falls back to a message if the browser blocks it).
async function copyText(text, okMessage) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMessage);
  } catch (err) {
    toast('Copy failed. Select the text and copy it manually.');
  }
}

// ---------- 2. STATE (values that change while you use the site) -----

const state = {
  balance: 0,
  deposits: [],
  withdrawals: [],
  orders: [],
  shopProducts: [],
  shopEnabled: false,
  pendingPayment: null,
  user: null,
  balanceHidden: false,
};

let authMode = 'login';

async function api(path, options) {
  let response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options && options.headers) },
    });
  } catch (error) {
    throw new Error('Cannot reach the app server. Configure .env, run npm install and npm start in the nexis holdings folder, then open http://localhost:3000.');
  }
  if (response.status === 204) return {};
  if (!(response.headers.get('content-type') || '').includes('application/json')) {
    throw new Error('The app API is unavailable. Configure .env, run npm install and npm start in the nexis holdings folder, then open http://localhost:3000.');
  }
  let result;
  try {
    result = await response.json();
  } catch (error) {
    throw new Error('The server returned an invalid response.');
  }
  if (!response.ok) {
    const requestError = new Error(result.error || 'Request failed.');
    requestError.status = response.status;
    throw requestError;
  }
  return result;
}

function showAuth(errorMessage) {
  $('#auth-screen').hidden = false;
  $('#dashboard').hidden = true;
  $('#tabbar').hidden = true;
  $('#account-actions').hidden = true;
  $('#auth-error').textContent = errorMessage || '';
}

async function loadAccount(resumePending) {
  const { account } = await api('/api/account');
  state.balance = account.balance;
  state.deposits = account.deposits;
  state.withdrawals = account.withdrawals;
  state.orders = account.orders || [];
  state.pendingPayment = account.pendingPayment;
  renderHome();
  if (resumePending !== false && account.pendingPayment && !paymentPolling) {
    paymentPolling = true;
    $('#err-deposit').textContent = 'A deposit is still processing. Waiting for Paystack confirmation...';
    checkPayment(account.pendingPayment.reference, Date.now());
  }
}

async function signInOrRegister(event) {
  event.preventDefault();
  $('#auth-error').textContent = '';
  $('#auth-submit').disabled = true;
  try {
    const result = await api('/api/auth/' + authMode, {
      method: 'POST',
      body: JSON.stringify({
        email: $('#auth-email').value.trim(),
        password: $('#auth-password').value,
      }),
    });
    state.user = result.user;
    $('#account-email').textContent = state.user.email;
    $('#auth-screen').hidden = true;
    $('#dashboard').hidden = false;
    $('#tabbar').hidden = false;
    $('#account-actions').hidden = false;
    await loadAccount();
    show('home');
  } catch (error) {
    state.user = null;
    showAuth(error.message);
  } finally {
    $('#auth-submit').disabled = false;
  }
}

$('#auth-form').addEventListener('submit', signInOrRegister);
$('#password-toggle').addEventListener('click', (event) => {
  const button = event.currentTarget;
  const password = $('#auth-password');
  const visible = password.type === 'password';
  password.type = visible ? 'text' : 'password';
  $('#password-show-icon').hidden = visible;
  $('#password-hide-icon').hidden = !visible;
  button.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  button.setAttribute('aria-pressed', String(visible));
});
$('#auth-toggle').addEventListener('click', () => {
  authMode = authMode === 'login' ? 'register' : 'login';
  const registering = authMode === 'register';
  $('#auth-password').type = 'password';
  $('#password-show-icon').hidden = false;
  $('#password-hide-icon').hidden = true;
  $('#password-toggle').setAttribute('aria-label', 'Show password');
  $('#password-toggle').setAttribute('aria-pressed', 'false');
  $('#auth-title').textContent = registering ? 'Create your account' : 'Sign in';
  $('#auth-description').textContent = registering ? 'Use a valid email and a password of at least 12 characters.' : 'Sign in to view your account.';
  $('#auth-password').autocomplete = registering ? 'new-password' : 'current-password';
  $('#auth-submit').textContent = registering ? 'Create account' : 'Sign in';
  $('#auth-toggle').textContent = registering ? 'Already have an account? Sign in' : 'Create an account';
  $('#auth-error').textContent = '';
});

$('#logout-button').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST', body: '{}' });
    state.user = null;
    state.balance = 0;
    state.deposits = [];
    state.withdrawals = [];
    state.orders = [];
    state.pendingPayment = null;
    showAuth();
  } catch (error) {
    toast(error.message);
  }
});

// ---------- 3. NAVIGATION -------------------------------------------

// Show one page (section) and hide all the others.
function show(name) {
  $$('.view').forEach((view) => { view.hidden = view.id !== 'view-' + name; });

  // Highlight the matching tab. Team and Deposit/Withdraw belong to other tabs.
  const tabFor = { home: 'home', deposit: 'home', withdraw: 'home', shop: 'shop', purchases: 'shop', refer: 'refer', team: 'refer', about: 'about' };
  $$('.tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tabFor[name]));

  // Refresh the page content each time you open it.
  if (name === 'home') renderHome();
  if (name === 'deposit') renderDeposit();
  if (name === 'withdraw') renderWithdraw();
  if (name === 'shop') renderMarket();
  if (name === 'purchases') renderPurchases();
  if (name === 'team') renderTeam();

  window.scrollTo(0, 0);
}

// One click listener for EVERY button that has data-go="pagename".
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-go]');
  if (button) show(button.dataset.go);
});

// ---------- 4. REUSABLE HTML BUILDERS -------------------------------

// A row in a history list (deposits / withdrawals).
function historyRows(rows) {
  if (rows.length === 0) return '<p class="empty">Nothing here yet.</p>';
  return rows.map((r) => `
    <div class="row">
      <div><strong>GH₵${money(r.amount)}</strong><small>${esc(r.date)} · ${esc(r.network)}</small></div>
      <span class="badge ${r.status.toLowerCase()}">${esc(r.status)}</span>
    </div>`).join('');
}

// ---------- 5. HOME -------------------------------------------------

// Icons for the shortcut tiles (SVG path drawings).
const TILES = [
  { label: 'Deposit',  go: 'deposit',  path: 'M3 9a3 3 0 013-3h12a3 3 0 013 3v8a3 3 0 01-3 3H6a3 3 0 01-3-3zM3 10h18M16 15h2' },
  { label: 'Market',   go: 'shop',     path: 'M3 4h2l2.4 11.2a2 2 0 002 1.6h8.7a2 2 0 002-1.6L22 8H6M10 21a1 1 0 100-2 1 1 0 000 2zm8 0a1 1 0 100-2 1 1 0 000 2z' },
  { label: 'Team',     go: 'team',     path: 'M9 4.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7zM2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5M16 4.5a3.5 3.5 0 010 7M18 14.5c2 .6 3.5 2.2 3.5 5.5' },
  { label: 'Refer',    go: 'refer',    path: 'M4 8h16v4H4zM5 12h14v9H5zM12 8v13M12 8S9 8 8 6s1-3 2-3 2 2 2 5zm0 0s3 0 4-2-1-3-2-3-2 2-2 5z' },
  { label: 'About',    go: 'about',    path: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v6M12 7.5v.1' },
];

function renderTiles() {
  $('#tiles').innerHTML = TILES.map((t) => `
    <button class="tile" data-go="${t.go}">
      <span class="ic"><svg viewBox="0 0 24 24"><path d="${t.path}"/></svg></span>${t.label}
    </button>`).join('');
}

function sum(rows) { return rows.reduce((total, r) => total + r.amount, 0); }

function renderHome() {
  const hide = state.balanceHidden;
  $('#home-balance').textContent   = hide ? '••••' : money(state.balance);
  $('#home-deposited').textContent = hide ? '••••' : 'GH₵' + money(sum(state.deposits));
  $('#home-withdrawn').textContent = hide ? '••••' : 'GH₵' + money(sum(state.withdrawals));

  // Combine deposits and withdrawals into one list, newest first, keep 4.
  const activity = [
    ...state.deposits.map((r) => ({ ...r, kind: 'Deposit', sign: '+' })),
    ...state.withdrawals.map((r) => ({ ...r, kind: 'Withdrawal', sign: '-' })),
    ...state.orders.map((r) => ({ ...r, kind: 'Market purchase', sign: '-' })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);

  $('#home-activity').innerHTML = activity.length ? activity.map((r) => `
    <div class="row">
      <div><strong>${r.kind}</strong><small>${esc(r.date)} · ${esc(r.network || r.items)}</small></div>
      <strong class="${r.sign === '+' ? 'pos' : 'neg'}">${r.sign}GH₵${money(r.amount)}</strong>
    </div>`).join('') : '<p class="empty">Nothing here yet.</p>';
}

$('#toggle-balance').addEventListener('click', () => {
  state.balanceHidden = !state.balanceHidden;
  renderHome();
});

// ---------- 6. DEPOSIT ----------------------------------------------

function renderDeposit() {
  $('#deposit-history').innerHTML = historyRows(state.deposits);
}

let paymentPolling = false;

async function checkPayment(reference, startedAt) {
  if (Date.now() - startedAt > 5 * 60 * 1000) {
    $('#err-deposit').textContent = 'Payment is still processing. Your balance will update when Paystack confirms it.';
    paymentPolling = false;
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, 5000));
  try {
    const { payment } = await api('/api/payments/' + encodeURIComponent(reference) + '/verify', { method: 'POST', body: '{}' });
    if (payment.status === 'success') {
      await loadAccount();
      renderDeposit();
      renderHome();
      toast('Payment confirmed and balance updated');
      paymentPolling = false;
      return;
    }
    if (payment.status === 'failed') {
      $('#err-deposit').textContent = 'Payment was not completed. You can try again.';
      paymentPolling = false;
      return;
    }
    $('#err-deposit').textContent = payment.message || 'Waiting for Paystack payment confirmation...';
    checkPayment(reference, startedAt);
  } catch (error) {
    $('#err-deposit').textContent = error.message;
    paymentPolling = false;
  }
}

$('#deposit-submit').addEventListener('click', async () => {
  const input = $('#deposit-amount');
  const amount = Number(input.value);
  if (!input.value || !Number.isFinite(amount) || amount < 1) {
    $('#err-deposit').textContent = 'Enter an amount of at least GH₵1.00.';
    return;
  }
  if (paymentPolling) return;

  $('#deposit-submit').disabled = true;
  $('#err-deposit').textContent = '';
  try {
    const { payment } = await api('/api/payments', {
      method: 'POST',
      body: JSON.stringify({ amount }),
    });
    input.value = '';
    if (payment.status === 'failed') {
      $('#err-deposit').textContent = 'Payment was not completed. You can try again.';
      return;
    }
    if (payment.status === 'success') {
      await loadAccount();
      renderDeposit();
      renderHome();
      toast('Payment confirmed and balance updated');
      return;
    }
    window.location.assign(payment.authorizationUrl);
  } catch (error) {
    $('#err-deposit').textContent = error.message;
  } finally {
    $('#deposit-submit').disabled = false;
  }
});

// ---------- 7. WITHDRAW ---------------------------------------------

function renderWithdraw() {
  $('#withdraw-balance').textContent = 'GH₵' + money(state.balance);
  $('#withdraw-history').innerHTML = historyRows(state.withdrawals);
}

async function renderMarket() {
  $('#shop-error').textContent = '';
  try {
    const result = await api('/api/products');
    state.shopEnabled = result.enabled;
    state.shopProducts = result.products;
    $('#shop-demo').textContent = result.demoOnly
      ? 'Demo market only: these sample listings are not goods or investments. Duration, income, and revenue are placeholders; no earnings are generated or paid.'
      : 'Market is unavailable.';
    $('#my-purchases-count').textContent = String(state.orders.length);
    $('#shop-products').innerHTML = state.shopProducts.map((product) => `
      <article class="card shop-card" data-product-card>
        <div class="shop-product-head">
          <span class="coin">${esc(product.symbol[0])}</span>
          <div><strong>${esc(product.symbol)}</strong><small>${esc(product.name)}</small></div>
        </div>
        <small class="muted">${esc(product.category)} · ${product.stock} demo items left</small>
        <strong class="shop-price">GH₵${money(product.price)}</strong>
        <dl class="market-terms">
          <div><dt>Duration</dt><dd>${product.durationDays === null ? 'Add later' : `${product.durationDays} Days`}</dd></div>
          <div><dt>Daily income</dt><dd>${product.dailyIncome === null ? 'Add later' : `GH₵${money(product.dailyIncome)}`}</dd></div>
          <div><dt>Expected revenue</dt><dd>${product.expectedRevenue === null ? 'Add later' : `GH₵${money(product.expectedRevenue)}`}</dd></div>
          <div><dt>Earning time</dt><dd>${product.earningTime === null ? 'Add later' : esc(product.earningTime)}</dd></div>
        </dl>
        <label class="lbl">Quantity</label>
        <input class="input" data-quantity type="number" min="1" max="${product.stock}" step="1" value="1" ${product.stock ? '' : 'disabled'}>
        <button class="primary" type="button" data-buy-product="${esc(product.id)}" ${!state.shopEnabled || !product.stock ? 'disabled' : ''}>Buy item</button>
      </article>`).join('');
    $('#shop-orders').innerHTML = state.orders.length ? state.orders.map((order) => `
      <div class="row">
        <div><strong>${esc(order.items)}</strong><small>${esc(order.date)} · Demo order only; no delivery</small></div>
        <strong>GH₵${money(order.amount)}</strong>
      </div>`).join('') : '<p class="empty">No market purchases yet.</p>';
  } catch (error) {
    $('#shop-error').textContent = error.message;
  }
}

async function renderPurchases() {
  $('#purchases-error').textContent = '';
  try {
    await loadAccount(false);
    const recentSpend = state.orders.reduce((total, order) => total + Math.round(order.amount * 100), 0) / 100;
    $('#purchase-summary').innerHTML = `
      <div class="purchase-summary-card">
        <span class="purchase-summary-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 3h9l4 4v14H6a2 2 0 01-2-2V5a2 2 0 012-2z"/>
            <path d="M14 3v5h5M8 13h8M8 17h8"/>
          </svg>
        </span>
        <div class="purchase-summary-stats">
          <div><small>Recent purchases</small><strong>${state.orders.length}</strong></div>
          <div><small>Recent order total</small><strong>GH₵${money(recentSpend)}</strong></div>
        </div>
      </div>`;
    $('#purchases-list').innerHTML = state.orders.length ? state.orders.map((order) => `
      <article class="purchase-card">
        <span class="purchase-icon" aria-hidden="true">${esc(order.items.trim().charAt(0) || '?')}</span>
        <div class="purchase-details">
          <div class="purchase-title">
            <strong>${esc(order.items)}</strong>
            <span class="purchase-badge">Demo order</span>
          </div>
          <div class="purchase-meta">
            <span>Quantity: ${order.quantity}</span>
            <span>Placed ${esc(order.date)}</span>
          </div>
        </div>
        <div class="purchase-total"><small>Order total</small><strong>GH₵${money(order.amount)}</strong></div>
      </article>`).join('') : `
      <div class="purchase-empty">
        <span class="purchase-empty-icon" aria-hidden="true">▤</span>
        <strong>No purchases yet</strong>
        <p>Your market orders will appear here.</p>
        <button class="primary" type="button" data-go="shop">Browse the market</button>
      </div>`;
  } catch (error) {
    $('#purchases-error').textContent = error.message;
  }
}

async function placeMarketOrder(product, quantity) {
  try {
    const { order } = await api('/api/shop/orders', {
      method: 'POST',
      body: JSON.stringify({ productId: product.id, quantity }),
    });
    closeModal();
    await loadAccount(false);
    await renderMarket();
    toast(`Demo order recorded. New balance: GH₵${money(order.balance)}`);
  } catch (error) {
    closeModal();
    $('#shop-error').textContent = error.message;
  }
}

$('#shop-products').addEventListener('click', (event) => {
  const button = event.target.closest('[data-buy-product]');
  if (!button || !state.shopEnabled) return;
  const product = state.shopProducts.find((item) => item.id === button.dataset.buyProduct);
  if (!product) return;

  const quantity = Number(button.closest('[data-product-card]').querySelector('[data-quantity]').value);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > product.stock) {
    $('#shop-error').textContent = `Choose a quantity from 1 to ${product.stock}.`;
    return;
  }
  const total = Math.round(product.price * 100) * quantity / 100;
  if (total > state.balance) {
    $('#shop-error').textContent = 'Your balance is too low for this order. Deposit more or choose a lower-cost item.';
    return;
  }

  $('#shop-error').textContent = '';
  openModal(`
    <h2>Confirm demo order</h2>
    <p>${esc(product.symbol)} · ${esc(product.name)} × ${quantity}</p>
    <div class="summary">
      <span>Order total</span><span>GH₵${money(total)}</span>
      <span>Available balance</span><span>GH₵${money(state.balance)}</span>
      <span>Balance after order</span><span>GH₵${money(state.balance - total)}</span>
    </div>
    <p class="fine">This is a test-only order. No investment asset or physical item will be delivered.</p>
    <div class="btns">
      <button class="ghost" id="shop-cancel" type="button">Cancel</button>
      <button class="primary" id="shop-confirm" type="button">Confirm order</button>
    </div>`);
  $('#shop-cancel').onclick = closeModal;
  $('#shop-confirm').onclick = () => {
    $('#shop-confirm').disabled = true;
    placeMarketOrder(product, quantity);
  };
});

// ---------- 8. TEAM -------------------------------------------------

function renderTeam() {
  const active = DATA.team.filter((m) => m.status === 'Active').length;
  $('#team-stats').innerHTML = `
    <div class="card stat"><strong>${DATA.team.length}</strong><small>Referred</small></div>
    <div class="card stat"><strong>${active}</strong><small>Active</small></div>
    <div class="card stat"><strong>${DATA.team.length - active}</strong><small>Pending</small></div>`;

  $('#team-members').innerHTML = DATA.team.map((m) => `
    <div class="row">
      <div><strong>${esc(m.id)}</strong><small>Joined ${esc(m.joined)}</small></div>
      <span class="badge ${m.status.toLowerCase()}">${esc(m.status)}</span>
    </div>`).join('');

  $('#team-activity').innerHTML = DATA.teamActivity.map((a) => `
    <div class="row step">
      <span class="dot ${a.type}"></span>
      <div><strong>${esc(a.text)}</strong><small>${esc(a.date)}</small></div>
    </div>`).join('');
}

// ---------- 10. REFER -----------------------------------------------

$('#refer-link').textContent = DATA.referLink;
$('#copy-link').addEventListener('click', () => copyText(DATA.referLink, 'Link copied'));
$('#share-link').addEventListener('click', async () => {
  if (navigator.share) {
    try { await navigator.share({ title: 'Nexis Holdings', url: DATA.referLink }); } catch (e) { /* user cancelled */ }
  } else {
    copyText(DATA.referLink, 'Link copied');
  }
});

// ---------- 11. ABOUT (help center questions) -----------------------

$('#faq').innerHTML = DATA.faq.map((item) =>
  `<details><summary>${esc(item.q)}</summary><p>${esc(item.a)}</p></details>`).join('');

// ---------- 12. POP-UP (modal) --------------------------------------

function openModal(html) {
  $('#modal-body').innerHTML = html;
  $('#modal').hidden = false;
}
function closeModal() {
  $('#modal').hidden = true;
  $('#modal-body').innerHTML = '';
}
// Clicking the dark background closes the pop-up.
$('#modal').addEventListener('click', (event) => { if (event.target.id === 'modal') closeModal(); });

// ---------- 13. START ----------------------------------------------

async function startApp() {
  if (window.location.protocol === 'file:') {
    showAuth('Login requires the Node server. Configure .env, run npm install and npm start in the nexis holdings folder, then open http://localhost:3000.');
    return;
  }

  $('#auth-screen').hidden = false;
  try {
    const { user } = await api('/api/auth/me');
    state.user = user;
    $('#account-email').textContent = user.email;
    $('#auth-screen').hidden = true;
    $('#dashboard').hidden = false;
    $('#tabbar').hidden = false;
    $('#account-actions').hidden = false;
    const paymentReference = new URLSearchParams(window.location.search).get('reference');
    await loadAccount(!paymentReference);
    show('home');
    if (paymentReference) {
      try {
        const { payment } = await api('/api/payments/' + encodeURIComponent(paymentReference) + '/verify', {
          method: 'POST',
          body: '{}',
        });
        if (payment.status === 'success') {
          await loadAccount(false);
          toast('Payment confirmed and balance updated');
        } else if (payment.status === 'pending') {
          paymentPolling = true;
          $('#err-deposit').textContent = 'Waiting for Paystack to confirm your payment...';
          checkPayment(paymentReference, Date.now());
        } else {
          toast('Payment was not completed');
        }
      } catch (error) {
        toast(error.message);
        await loadAccount();
      }
      window.history.replaceState({}, document.title, '/');
    }
  } catch (error) {
    if (error.status === 401) {
      showAuth();
      return;
    }
    showAuth(error.message);
  }
}

renderTiles();
startApp();