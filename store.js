const catalogGrid = document.getElementById('catalogGrid');
const searchInput = document.getElementById('searchInput');
const categoryList = document.getElementById('categoryList');
const categoryTitle = document.getElementById('categoryTitle');
const crumbCategory = document.getElementById('crumbCategory');
let currentCategory = 'Todas';
let categoriesLoaded = false;

const checkoutModal = document.getElementById('checkoutModal');
const closeCheckoutBtn = document.getElementById('closeCheckoutBtn');
const checkoutForm = document.getElementById('checkoutForm');
const modalTitle = document.getElementById('modalTitle');
const modalDescription = document.getElementById('modalDescription');
const modalDeliveryBadge = document.getElementById('modalDeliveryBadge');
const customerNameInput = document.getElementById('customerName');
const customerEmailInput = document.getElementById('customerEmail');
const couponInput = document.getElementById('couponInput');
const applyCouponBtn = document.getElementById('applyCouponBtn');
const couponFeedback = document.getElementById('couponFeedback');
const summarySubtotal = document.getElementById('summarySubtotal');
const summaryDiscount = document.getElementById('summaryDiscount');
const summaryTotal = document.getElementById('summaryTotal');
const checkoutResult = document.getElementById('checkoutResult');

const lookupModal = document.getElementById('lookupModal');
const openLookupBtn = document.getElementById('openLookupBtn');
const closeLookupBtn = document.getElementById('closeLookupBtn');
const lookupForm = document.getElementById('lookupForm');
const lookupResult = document.getElementById('lookupResult');

let currentProduct = null;
let appliedCoupon = null;
let paymentProvider = 'mock';
let lastEmail = '';
let pollTimer = null;

const DELIVERY_LABELS = {
  file: 'Download Direto',
  license: 'Chave de Licença',
  hybrid: 'Arquivo + Licença'
};

function formatBRL(cents) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function ensureDocumentField() {
  if (paymentProvider !== 'picpay' || document.getElementById('customerDocument')) return;
  const wrap = document.createElement('div');
  wrap.className = 'field';
  wrap.innerHTML = '<label for="customerDocument">Seu CPF</label>' +
    '<input id="customerDocument" type="text" inputmode="numeric" maxlength="14" required placeholder="000.000.000-00" />';
  const before = checkoutForm.querySelector('.coupon-row');
  checkoutForm.insertBefore(wrap, before);
}

function renderCategories(categories) {
  categoryList.innerHTML = '';
  for (const cat of ['Todas', ...categories]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'side-item' + (cat === currentCategory ? ' active' : '');
    b.textContent = cat === 'Todas' ? 'Todas as categorias' : cat;
    b.addEventListener('click', () => {
      currentCategory = cat;
      categoryTitle.textContent = cat === 'Todas' ? 'Todos os produtos' : cat;
      crumbCategory.textContent = cat;
      for (const el of categoryList.children) el.classList.toggle('active', el === b);
      fetchCatalog();
    });
    categoryList.appendChild(b);
  }
}

async function fetchCatalog() {
  const params = new URLSearchParams({
    q: searchInput.value.trim(),
    category: currentCategory
  });
  const res = await fetch(`/api/products?${params.toString()}`);
  const data = await res.json();

  if (data.paymentProvider) paymentProvider = data.paymentProvider;
  ensureDocumentField();

  if (!categoriesLoaded && Array.isArray(data.categories)) {
    categoriesLoaded = true;
    renderCategories(data.categories);
  }

  renderCatalog(data.products || []);
}

function renderCatalog(products) {
  catalogGrid.innerHTML = '';
  if (products.length === 0) {
    catalogGrid.innerHTML = '<p class="muted">Nenhum produto encontrado.</p>';
    return;
  }

  for (const p of products) {
    const card = document.createElement('article');
    card.className = 'card';

    const banner = document.createElement('div');
    banner.className = 'card-banner has-image';

    // A imagem é buscada pelo "slug" do produto: /img/produtos/<slug>.jpg
    // Se não existir, volta pro banner padrão (preto e vermelho).
    const bannerImg = document.createElement('img');
    bannerImg.className = 'card-banner-img';
    bannerImg.alt = p.title;
    bannerImg.loading = 'lazy';
    bannerImg.src = `/img/produtos/${encodeURIComponent(p.slug)}.jpg`;
    bannerImg.addEventListener('error', () => {
      bannerImg.remove();
      banner.classList.remove('has-image');
    });

    const bannerText = document.createElement('span');
    bannerText.textContent = p.title;
    const bannerTag = document.createElement('small');
    bannerTag.textContent = DELIVERY_LABELS[p.delivery_type] || p.delivery_type;
    banner.append(bannerImg, bannerText, bannerTag);

    const body = document.createElement('div');
    body.className = 'card-body';

    const title = document.createElement('h3');
    title.textContent = p.title;

    const summary = document.createElement('p');
    summary.textContent = p.summary;

    const price = document.createElement('div');
    price.className = 'price';
    price.textContent = formatBRL(p.price_cents);

    const pix = document.createElement('div');
    pix.className = 'pix-note';
    pix.textContent = 'À vista no Pix';

    const btn = document.createElement('button');
    btn.className = 'btn btn-primary btn-block btn-buy';
    if (!p.inStock) {
      btn.disabled = true;
      btn.textContent = 'Esgotado';
    } else {
      btn.textContent = 'Comprar agora';
      btn.addEventListener('click', () => openCheckout(p));
    }

    body.append(title, summary, price, pix, btn);
    card.append(banner, body);
    catalogGrid.appendChild(card);
  }
}

function updateSummary() {
  if (!currentProduct) return;
  const sub = currentProduct.price_cents;
  const disc = appliedCoupon ? appliedCoupon.discountCents : 0;
  const total = Math.max(0, sub - disc);

  summarySubtotal.textContent = formatBRL(sub);
  summaryDiscount.textContent = `- ${formatBRL(disc)}`;
  summaryTotal.textContent = formatBRL(total);
}

function openCheckout(product) {
  currentProduct = product;
  appliedCoupon = null;
  couponInput.value = '';
  couponFeedback.textContent = '';
  checkoutResult.classList.add('hidden');
  checkoutResult.innerHTML = '';

  modalDeliveryBadge.textContent = DELIVERY_LABELS[product.delivery_type] || '';
  modalTitle.textContent = product.title;
  modalDescription.textContent = product.description;
  updateSummary();
  checkoutModal.showModal();
}

closeCheckoutBtn.addEventListener('click', () => checkoutModal.close());

applyCouponBtn.addEventListener('click', async () => {
  if (!currentProduct) return;
  const code = couponInput.value.trim();
  if (!code) return;

  const res = await fetch('/api/coupons/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ productId: currentProduct.id, couponCode: code })
  });
  const data = await res.json();

  if (!res.ok) {
    appliedCoupon = null;
    couponFeedback.textContent = data.error || 'Cupom inválido.';
    updateSummary();
    return;
  }

  appliedCoupon = data;
  couponFeedback.textContent = `Cupom ${data.code} aplicado!`;
  updateSummary();
});

checkoutForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentProduct) return;
  lastEmail = customerEmailInput.value.trim();

  const docInput = document.getElementById('customerDocument');
  const res = await fetch('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      productId: currentProduct.id,
      customerName: customerNameInput.value.trim(),
      customerEmail: customerEmailInput.value.trim(),
      customerDocument: docInput ? docInput.value.replace(/\D/g, '') : undefined,
      couponCode: appliedCoupon ? appliedCoupon.code : null
    })
  });

  const data = await res.json();
  checkoutResult.classList.remove('hidden');

  if (!res.ok) {
    checkoutResult.innerHTML = `<p class="error-text">${data.error || 'Erro ao processar pedido.'}</p>`;
    return;
  }

  renderOrderBox(checkoutResult, data.order, data.payment);
  fetchCatalog();
});

function startPolling(container, order) {
  if (pollTimer) clearInterval(pollTimer);
  if (!lastEmail) return;
  const startedAt = Date.now();

  pollTimer = setInterval(async () => {
    const dialog = container.closest('dialog');
    if (!container.isConnected || (dialog && !dialog.open) || Date.now() - startedAt > 20 * 60 * 1000) {
      clearInterval(pollTimer);
      pollTimer = null;
      return;
    }
    try {
      const params = new URLSearchParams({ orderId: order.id, email: lastEmail });
      const r = await fetch(`/api/orders/lookup?${params.toString()}`);
      const d = await r.json();
      if (r.ok && d.order && d.order.status === 'paid') {
        clearInterval(pollTimer);
        pollTimer = null;
        renderOrderBox(container, d.order, {});
        fetchCatalog();
      }
    } catch (_e) { /* tenta de novo no próximo ciclo */ }
  }, 5000);
}

function renderOrderBox(container, order, payment = {}) {
  container.innerHTML = '';

  const idLine = document.createElement('p');
  idLine.className = 'small';
  idLine.innerHTML = `Pedido: <code>${order.id}</code> (guarde este ID para consultar depois)`;
  container.appendChild(idLine);

  if (order.status === 'paid') {
    const ok = document.createElement('p');
    ok.innerHTML = '<strong>Pagamento confirmado!</strong> Sua entrega está liberada:';
    container.appendChild(ok);

    if (order.licenseKey) {
      const keyDiv = document.createElement('div');
      keyDiv.className = 'key-box';
      keyDiv.textContent = order.licenseKey;
      container.appendChild(keyDiv);
    }

    if (order.downloadUrl) {
      const dl = document.createElement('a');
      dl.href = order.downloadUrl;
      dl.className = 'btn btn-success btn-block';
      dl.textContent = `Baixar Arquivo (${order.downloadCount}/${order.maxDownloads} downloads)`;
      container.appendChild(dl);
    }
    return;
  }

  const pending = document.createElement('p');
  pending.textContent = 'Aguardando confirmação do pagamento.';
  container.appendChild(pending);

  if (payment.qrBase64) {
    const img = document.createElement('img');
    img.src = payment.qrBase64;
    img.alt = 'QR Code Pix';
    img.style.cssText = 'display:block;margin:12px auto;width:200px;height:200px;background:#fff;padding:8px;border-radius:8px';
    container.appendChild(img);
  }

  if (payment.qrCode) {
    const pixArea = document.createElement('textarea');
    pixArea.rows = 3;
    pixArea.readOnly = true;
    pixArea.value = payment.qrCode;
    container.appendChild(pixArea);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary btn-block';
    copyBtn.style.marginTop = '8px';
    copyBtn.textContent = 'Copiar código Pix';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(payment.qrCode);
        copyBtn.textContent = 'Copiado!';
      } catch (_e) {
        pixArea.select();
      }
    });
    container.appendChild(copyBtn);

    if (payment.mode !== 'mock') startPolling(container, order);
  }

  if (payment.mode === 'mock') {
    const mockBtn = document.createElement('button');
    mockBtn.type = 'button';
    mockBtn.className = 'btn btn-primary btn-block';
    mockBtn.textContent = 'Simular Pagamento Aprovado (Modo Teste)';
    mockBtn.addEventListener('click', async () => {
      const r = await fetch(`/api/orders/${encodeURIComponent(order.id)}/confirm-mock`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok) {
        container.innerHTML = `<p class="error-text">${d.error || 'Erro ao confirmar.'}</p>`;
        return;
      }
      renderOrderBox(container, d.order, {});
      fetchCatalog();
    });
    container.appendChild(mockBtn);
  }
}

openLookupBtn.addEventListener('click', () => {
  lookupResult.classList.add('hidden');
  lookupModal.showModal();
});
closeLookupBtn.addEventListener('click', () => lookupModal.close());

lookupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const orderId = document.getElementById('lookupOrderId').value.trim();
  const email = document.getElementById('lookupEmail').value.trim();
  lastEmail = email;

  const params = new URLSearchParams({ orderId, email });
  const res = await fetch(`/api/orders/lookup?${params.toString()}`);
  const data = await res.json();

  lookupResult.classList.remove('hidden');
  if (!res.ok) {
    lookupResult.innerHTML = `<p class="error-text">${data.error || 'Pedido não encontrado.'}</p>`;
    return;
  }

  renderOrderBox(lookupResult, data.order, data.payment);
});

searchInput.addEventListener('input', fetchCatalog);

fetchCatalog();