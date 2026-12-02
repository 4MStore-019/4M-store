const authSection = document.getElementById('authSection');
const adminApp = document.getElementById('adminApp');
const authForm = document.getElementById('authForm');
const adminTokenInput = document.getElementById('adminTokenInput');
const authError = document.getElementById('authError');
const logoutBtn = document.getElementById('logoutBtn');

let adminToken = sessionStorage.getItem('adminToken') || '';

// Escapa texto antes de colocar em innerHTML (evita injeção de HTML/JS).
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBRL(cents) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

async function apiAdmin(url, options = {}) {
  const headers = { ...(options.headers || {}), 'x-admin-token': adminToken };
  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Erro na requisição');
  }
  return data;
}

async function initAdmin() {
  if (!adminToken) return;
  try {
    await loadAllAdminData();
    authSection.classList.add('hidden');
    adminApp.classList.remove('hidden');
    logoutBtn.classList.remove('hidden');
  } catch (err) {
    sessionStorage.removeItem('adminToken');
    adminToken = '';
    authError.textContent = err.message;
  }
}

authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  authError.textContent = '';
  adminToken = adminTokenInput.value.trim();
  sessionStorage.setItem('adminToken', adminToken);
  await initAdmin();
});

logoutBtn.addEventListener('click', () => {
  sessionStorage.removeItem('adminToken');
  location.reload();
});

// Tabs
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.remove('hidden');
  });
});

async function loadAllAdminData() {
  const [dash, prodData, filesData, couponsData, ordersData] = await Promise.all([
    apiAdmin('/api/admin/dashboard'),
    apiAdmin('/api/admin/products'),
    apiAdmin('/api/admin/storage-files'),
    apiAdmin('/api/admin/coupons'),
    apiAdmin('/api/admin/orders')
  ]);

  // KPIs
  const s = dash.stats;
  document.getElementById('kpiGrid').innerHTML = `
    <div class="kpi"><span>Receita Confirmada</span><strong>${formatBRL(s.revenue_cents)}</strong></div>
    <div class="kpi"><span>Pedidos Pagos</span><strong>${s.paid_orders} / ${s.total_orders}</strong></div>
    <div class="kpi"><span>Produtos Ativos</span><strong>${s.active_products}</strong></div>
    <div class="kpi"><span>Chaves Disponíveis</span><strong>${s.available_keys}</strong></div>
  `;

  // Storage files
  const filesList = document.getElementById('storageFilesList');
  filesList.innerHTML = '';
  for (const f of filesData.files) {
    const li = document.createElement('li');
    li.textContent = `${f.name} (${(f.sizeBytes / 1024).toFixed(1)} KB)`;
    filesList.appendChild(li);
  }

  // Products table & key select
  const tbody = document.getElementById('adminProductsBody');
  const keySelect = document.getElementById('keyProductSelect');
  tbody.innerHTML = '';
  keySelect.innerHTML = '';

  for (const p of prodData.products) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>#${p.id}</td>
      <td><strong>${esc(p.title)}</strong><br><span class="small">${esc(p.slug)} • v${esc(p.version)}</span></td>
      <td>${esc(p.delivery_type)}</td>
      <td>${formatBRL(p.price_cents)}</td>
      <td>${p.available_keys} disp. / ${p.assigned_keys} usadas</td>
      <td>${p.active ? 'Ativo' : 'Inativo'}</td>
      <td><button class="btn btn-sm btn-secondary toggle-btn">${p.active ? 'Desativar' : 'Ativar'}</button></td>
    `;
    tr.querySelector('.toggle-btn').addEventListener('click', async () => {
      await apiAdmin(`/api/admin/products/${p.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ active: !p.active })
      });
      await loadAllAdminData();
    });
    tbody.appendChild(tr);

    if (p.delivery_type === 'license' || p.delivery_type === 'hybrid') {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `#${p.id} - ${p.title} (${p.available_keys} disponíveis)`;
      keySelect.appendChild(opt);
    }
  }

  // Coupons
  const couponsBody = document.getElementById('couponsBody');
  couponsBody.innerHTML = '';
  for (const c of couponsData.coupons) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><code>${esc(c.code)}</code></td>
      <td>${esc(c.discount_type)}</td>
      <td>${c.discount_type === 'percentage' ? c.discount_value + '%' : formatBRL(c.discount_value)}</td>
      <td>${c.used_count} / ${c.max_uses ?? '∞'}</td>
      <td>${c.active ? 'Sim' : 'Não'}</td>
    `;
    couponsBody.appendChild(tr);
  }

  // Orders
  const ordersBody = document.getElementById('adminOrdersBody');
  ordersBody.innerHTML = '';
  for (const o of ordersData.orders) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><code>${esc(o.id.slice(0, 8))}...</code></td>
      <td>${esc(o.customer_name)}<br><span class="small">${esc(o.customer_email)}</span></td>
      <td>${esc(o.product_title)}</td>
      <td>${formatBRL(o.total_cents)}</td>
      <td>${esc(o.status)}</td>
      <td>${o.status === 'pending' ? '<button class="btn btn-sm btn-success fulfill-btn">Liberar Manual</button>' : '-'}</td>
    `;
    const btn = tr.querySelector('.fulfill-btn');
    if (btn) {
      btn.addEventListener('click', async () => {
        await apiAdmin(`/api/admin/orders/${o.id}/fulfill`, { method: 'POST' });
        await loadAllAdminData();
      });
    }
    ordersBody.appendChild(tr);
  }

  // Logs
  const logsBody = document.getElementById('logsBody');
  logsBody.innerHTML = '';
  for (const l of dash.recentLogs) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="small">${esc(l.created_at)}</td>
      <td>${esc(l.actor)}</td>
      <td><code>${esc(l.action)}</code></td>
      <td>${esc(l.target_type)} ${esc(l.target_id)}</td>
      <td class="small">${esc(l.details)}</td>
    `;
    logsBody.appendChild(tr);
  }
}

// Upload
document.getElementById('uploadForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fileInput = document.getElementById('fileInput');
  const feedback = document.getElementById('uploadFeedback');
  if (!fileInput.files[0]) return;

  const fd = new FormData();
  fd.append('file', fileInput.files[0]);

  try {
    const res = await apiAdmin('/api/admin/upload', { method: 'POST', body: fd });
    feedback.textContent = `Arquivo salvo: ${res.filePath}`;
    document.getElementById('pFilePath').value = res.filePath;
    fileInput.value = '';
    await loadAllAdminData();
  } catch (err) {
    feedback.textContent = err.message;
  }
});

// New Product
document.getElementById('newProductForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const feedback = document.getElementById('productFeedback');
  try {
    const priceFloat = parseFloat(document.getElementById('pPrice').value || '0');
    await apiAdmin('/api/admin/products', {
      method: 'POST',
      body: JSON.stringify({
        title: document.getElementById('pTitle').value,
        slug: document.getElementById('pSlug').value,
        category: document.getElementById('pCategory').value,
        version: document.getElementById('pVersion').value,
        priceCents: Math.round(priceFloat * 100),
        deliveryType: document.getElementById('pDeliveryType').value,
        filePath: document.getElementById('pFilePath').value || null,
        summary: document.getElementById('pSummary').value,
        description: document.getElementById('pDescription').value,
        featured: document.getElementById('pFeatured').checked
      })
    });
    feedback.textContent = 'Produto criado com sucesso!';
    e.target.reset();
    await loadAllAdminData();
  } catch (err) {
    feedback.textContent = err.message;
  }
});

// Add License Keys
document.getElementById('addKeysForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const feedback = document.getElementById('keysFeedback');
  const productId = document.getElementById('keyProductSelect').value;
  const keysText = document.getElementById('keysTextarea').value;

  try {
    const res = await apiAdmin(`/api/admin/products/${productId}/keys`, {
      method: 'POST',
      body: JSON.stringify({ keysText })
    });
    feedback.textContent = `${res.inserted} chaves importadas (de ${res.submitted} enviadas).`;
    document.getElementById('keysTextarea').value = '';
    await loadAllAdminData();
  } catch (err) {
    feedback.textContent = err.message;
  }
});

// Create Coupon
document.getElementById('couponForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const feedback = document.getElementById('couponAdminFeedback');
  const maxUsesRaw = document.getElementById('cMaxUses').value;
  try {
    await apiAdmin('/api/admin/coupons', {
      method: 'POST',
      body: JSON.stringify({
        code: document.getElementById('cCode').value,
        discountType: document.getElementById('cType').value,
        discountValue: parseInt(document.getElementById('cValue').value, 10),
        maxUses: maxUsesRaw ? parseInt(maxUsesRaw, 10) : null
      })
    });
    feedback.textContent = 'Cupom criado!';
    e.target.reset();
    await loadAllAdminData();
  } catch (err) {
    feedback.textContent = err.message;
  }
});

initAdmin();