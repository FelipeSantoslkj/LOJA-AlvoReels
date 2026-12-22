'use strict';

// =============================================
// LOJA ALVOREELS — SUPABASE
// =============================================

const SHEET_CSV_URL =
  'https://docs.google.com/spreadsheets/d/1fUzFhyd4PdtQJ4jzg3aHvTvikfvkhgmWj-vOCXFzqVo/export?format=csv';

const SHEET_WRITE_URL =
  'https://script.google.com/macros/s/AKfycbw4ZD1NO5vU0lP19KlG1m-zxlN8I3wm2DoNo10_Enw3LY5UnfaV_ndpCxPF58s7h7mq/exec';

const MAX_IMAGE_SIZE = 20 * 1024 * 1024;
const MAX_IMAGE_SIDE = 1400;
const STORAGE_FEE = 1;
const PERCENT_STORAGE_KEY = 'alvoreels_custom_percents';

const $ = id => document.getElementById(id);

const supabaseUrl = window.ALVO_SUPABASE_URL;
const supabaseKey = window.ALVO_SUPABASE_ANON_KEY;

let supabaseClient = null;
let products = [];
let selectedProduct = null;
let selectedReturnProduct = null;
let deferredInstallPrompt = null;
let toastTimer = null;
let salesCache = {};
let returnsCache = [];
let returnsLoaded = false;
let currentUser = null;
let appVisible = false;
let appLoadPromise = null;
let passwordRecoveryActive = false;
let customPercents = loadCustomPercents();

function loadCustomPercents() {
  try {
    return JSON.parse(localStorage.getItem(PERCENT_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveCustomPercents() {
  localStorage.setItem(PERCENT_STORAGE_KEY, JSON.stringify(customPercents));
}

function parsePercent(value) {
  const num = Number.parseFloat(String(value ?? '').replace('%', '').replace(',', '.').trim());
  return Number.isFinite(num) ? num : 13;
}

function formatPercent(value) {
  return `${Number(value).toFixed(1).replace('.', ',')}%`;
}

function getEffectivePercent(product) {
  const key = product.sku || product.name;
  if (Object.prototype.hasOwnProperty.call(customPercents, key)) {
    return Number(customPercents[key]);
  }
  return parsePercent(product.percentage);
}

function getCalculatedNormalProfit(product) {
  const normalPrice = parseMoney(product.price);
  const pct = getEffectivePercent(product);
  return Math.max(0, normalPrice * (pct / 100));
}

// =============================================
// INICIALIZAÇÃO
// =============================================

function initializeSupabase() {
  if (!window.supabase || !supabaseUrl || !supabaseKey) {
    throw new Error('Configuração do Supabase não encontrada. Confira supabase-config.js.');
  }

  supabaseClient = window.supabase.createClient(supabaseUrl, supabaseKey);
}

function showToast(message) {
  const toast = $('toast');
  if (!toast) return;

  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3000);
}

function setConnection(message, good = false) {
  const el = $('connectionState');
  if (!el) return;

  el.textContent = message;
  el.style.borderColor = good ? '#24664d' : '#59401f';
  el.style.color = good ? '#8de0bc' : '#e5c28f';
}

function showAuthMessage(message, error = false) {
  const el = $('authMessage');
  if (!el) {
    showToast(message);
    return;
  }

  el.textContent = message;
  el.classList.remove('hidden');
  el.style.color = error ? '#ff8585' : '#8de0bc';
}

function openDialog(dialog) {
  if (!dialog) return;
  dialog.classList.add('open');
  if (typeof dialog.showModal === 'function' && !dialog.open) {
    try {
      dialog.showModal();
    } catch (e) {
      dialog.setAttribute('open', '');
    }
  } else {
    dialog.setAttribute('open', '');
  }
}

function closeDialog(dialog) {
  if (!dialog) return;
  dialog.classList.remove('open');
  if (typeof dialog.close === 'function' && dialog.open) {
    try {
      dialog.close();
    } catch (e) {
      dialog.removeAttribute('open');
    }
  } else {
    dialog.removeAttribute('open');
  }
}

function showApp() {
  if (passwordRecoveryActive) {
    showPasswordReset();
    return Promise.resolve();
  }

  const loginView = $('loginView');
  const resetView = $('passwordResetView');
  const appView = $('appView');

  if (loginView) {
    loginView.classList.add('hidden');
    loginView.style.display = 'none';
  }
  if (resetView) {
    resetView.classList.add('hidden');
    resetView.style.display = 'none';
  }
  if (appView) {
    appView.classList.remove('hidden');
    appView.style.display = '';
  }

  if (appVisible && appLoadPromise) return appLoadPromise;

  appVisible = true;
  populateMonthSelect();

  appLoadPromise = Promise.allSettled([loadProducts(), loadSalesSummary(), loadReturns()])
    .finally(() => { appLoadPromise = null; });

  return appLoadPromise;
}

function showLogin() {
  appVisible = false;
  appLoadPromise = null;

  const loginView = $('loginView');
  const resetView = $('passwordResetView');
  const appView = $('appView');

  if (resetView) {
    resetView.classList.add('hidden');
    resetView.style.display = 'none';
  }
  if (appView) {
    appView.classList.add('hidden');
    appView.style.display = 'none';
  }
  if (loginView) {
    loginView.classList.remove('hidden');
    loginView.style.display = '';
  }
}

// =============================================
// AUTENTICAÇÃO SUPABASE
// =============================================

async function login(event) {
  event.preventDefault();

  const email = $('loginEmail').value.trim();
  const password = $('loginPassword').value;

  if (!email || !password) return;

  showAuthMessage('Verificando acesso...');

  const { data, error } = await supabaseClient.auth.signInWithPassword({
    email,
    password
  });

  if (error) {
    showAuthMessage(error.message, true);
    return;
  }

  currentUser = data.user;
  showApp();
}

async function createAccount() {
  const email = $('loginEmail').value.trim();
  const password = $('loginPassword').value;

  if (!email || !password) {
    showAuthMessage('Informe seu e-mail e uma senha.', true);
    return;
  }

  if (password.length < 6) {
    showAuthMessage('A senha precisa ter pelo menos 6 caracteres.', true);
    return;
  }

  showAuthMessage('Criando sua conta...');

  const { data, error } = await supabaseClient.auth.signUp({
    email,
    password
  });

  if (error) {
    showAuthMessage(error.message, true);
    return;
  }

  if (data.session) {
    currentUser = data.user;
    showApp();
  } else {
    showAuthMessage('Conta criada. Confira seu e-mail para confirmar o cadastro.');
  }
}

async function recoverPassword() {
  const email = $('loginEmail').value.trim();

  if (!email) {
    showAuthMessage('Informe seu e-mail para recuperar a senha.', true);
    $('loginEmail')?.focus();
    return;
  }

  showAuthMessage('Enviando o link de recuperação...');

  const redirectUrl = new URL(window.location.pathname, window.location.origin);
  redirectUrl.searchParams.set('flow', 'recovery');
  const redirectTo = redirectUrl.toString();

  const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo });

  if (error) {
    showAuthMessage('Não foi possível enviar o e-mail: ' + error.message, true);
    return;
  }

  showAuthMessage('E-mail enviado! Abra o link neste mesmo navegador para cadastrar uma nova senha.');
}

function showPasswordReset(message = '') {
  passwordRecoveryActive = true;
  appVisible = false;

  const appView = $('appView');
  const loginView = $('loginView');

  if (appView) {
    appView.classList.add('hidden');
    appView.style.display = 'none';
  }
  if (loginView) {
    loginView.classList.add('hidden');
    loginView.style.display = 'none';
  }

  let view = $('passwordResetView');

  if (!view) {
    view = document.createElement('main');
    view.id = 'passwordResetView';
    view.className = 'login-shell';

    view.innerHTML = `
      <section class="login-card">
        <img class="login-logo" src="assets/logo-alvoreels.webp" alt="AlvoReels" decoding="async">
        <p class="eyebrow">SEGURANÇA DA CONTA</p>
        <h1>Nova senha</h1>
        <p class="muted login-intro">Cadastre uma nova senha para acessar a Loja AlvoReels.</p>

        <form id="passwordResetForm">
          <label for="newPassword">Nova senha</label>
          <input
            id="newPassword"
            type="password"
            autocomplete="new-password"
            placeholder="Digite a nova senha"
            minlength="6"
            required
          >

          <label for="confirmNewPassword">Confirmar nova senha</label>
          <input
            id="confirmNewPassword"
            type="password"
            autocomplete="new-password"
            placeholder="Digite novamente"
            minlength="6"
            required
          >

          <button id="saveNewPasswordBtn" class="btn btn-primary full" type="submit">
            Salvar nova senha
          </button>
        </form>

        <p id="passwordResetMessage" class="message hidden" role="status"></p>
      </section>
    `;

    document.body.append(view);
    $('passwordResetForm').addEventListener('submit', updatePassword);
  }

  view.classList.remove('hidden');
  view.style.display = '';

  const status = $('passwordResetMessage');
  if (message && status) {
    status.textContent = message;
    status.classList.remove('hidden');
    status.style.color = '#ff8585';
  }
}

async function updatePassword(event) {
  event.preventDefault();

  const password = $('newPassword')?.value || '';
  const confirmation = $('confirmNewPassword')?.value || '';
  const status = $('passwordResetMessage');
  const button = $('saveNewPasswordBtn');

  if (password.length < 6) {
    status.textContent = 'A senha precisa ter pelo menos 6 caracteres.';
    status.style.color = '#ff8585';
    status.classList.remove('hidden');
    return;
  }

  if (password !== confirmation) {
    status.textContent = 'As senhas não são iguais. Confira e tente novamente.';
    status.style.color = '#ff8585';
    status.classList.remove('hidden');
    return;
  }

  button.disabled = true;
  button.textContent = 'Salvando...';

  const { error } = await supabaseClient.auth.updateUser({ password });

  if (error) {
    status.textContent = 'Não foi possível atualizar a senha: ' + error.message;
    status.style.color = '#ff8585';
    status.classList.remove('hidden');
    button.disabled = false;
    button.textContent = 'Salvar nova senha';
    return;
  }

  status.textContent = 'Senha atualizada com sucesso! Você já pode entrar com a nova senha.';
  status.style.color = '#8de0bc';
  status.classList.remove('hidden');
  button.textContent = 'Senha salva';

  await supabaseClient.auth.signOut();
  currentUser = null;
  passwordRecoveryActive = false;

  showLogin();
  showAuthMessage('Senha alterada com sucesso. Entre usando sua nova senha.');
  window.history.replaceState({}, document.title, window.location.pathname);
}

async function logout() {
  const { error } = await supabaseClient.auth.signOut();

  if (error) {
    showToast('Não foi possível sair: ' + error.message);
    return;
  }

  currentUser = null;
  appVisible = false;
  appLoadPromise = null;
  products = [];
  salesCache = {};
  returnsCache = [];
  returnsLoaded = false;

  showLogin();
}

// =============================================
// DATAS E MESES
// =============================================

function currentMonthValue(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function monthKeyFromValue(value) {
  if (!value) value = currentMonthValue();
  const [year, month] = value.split('-').map(Number);
  return `${month}/${String(year).slice(-2)}`;
}

function monthLabel(value) {
  const [year, month] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('pt-BR', {
    month: 'long',
    year: 'numeric'
  }).format(new Date(year, month - 1, 1));
}

function selectedMonthValue() {
  return $('dashboardMonth')?.value || currentMonthValue();
}

function monthDateRange(value) {
  const [year, month] = value.split('-').map(Number);
  const start = new Date(year, month - 1, 1);
  const end = new Date(year, month, 1);

  const toLocalISO = date => {
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString();
  };

  return {
    start: toLocalISO(start),
    end: toLocalISO(end)
  };
}

function populateMonthSelect() {
  const select = $('dashboardMonth');
  if (!select) return;

  const current = currentMonthValue();
  const selected = select.value || current;
  select.innerHTML = '';

  const [year, month] = current.split('-').map(Number);
  const start = new Date(year, month - 1, 1);

  for (let i = 0; i < 1200; i++) {
    const date = new Date(start.getFullYear(), start.getMonth() + i, 1);
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const option = document.createElement('option');
    option.value = value;
    option.textContent = monthLabel(value);
    select.append(option);
  }

  select.value = selected >= current ? selected : current;
}

// =============================================
// FORMATAÇÃO E CSV
// =============================================

function parseMoney(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }

  const cleaned = String(value ?? '')
    .trim()
    .replace(/R\$\s?/gi, '')
    .replace(/\./g, '')
    .replace(',', '.')
    .replace(/[^0-9.-]/g, '');

  const number = Number.parseFloat(cleaned);
  return Number.isFinite(number) ? number : 0;
}

function money(value) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(Number(value) || 0);
}

function parseCsv(csvText) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < csvText.length; i++) {
    const char = csvText[i];
    const next = csvText[i + 1];

    if (char === '"' && quoted && next === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === ',' && !quoted) {
      row.push(field.trim());
      field = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && next === '\n') i++;
      row.push(field.trim());
      if (row.some(cell => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field.length || row.length) {
    row.push(field.trim());
    if (row.some(cell => cell !== '')) rows.push(row);
  }

  return rows;
}

function mapSheetRows(csvText) {
  const rows = parseCsv(csvText);

  return rows.slice(1).map(parts => {
    const name = parts[1] || parts[0] || 'Produto sem nome';
    const sku = parts[2] || parts.find(value => /^[A-Z]{2,4}[-_]?\d+/i.test(value)) || 'SKU N/D';
    const cost = parts[3] || '0,00';
    const percentage = (parts[5] && parts[5].includes('%'))
      ? parts[5]
      : (parts.find(value => value.includes('%')) || '13,0%');
    const profit = parts[9] || '0,00';
    const price = parts[10] || '0,00';
    const offerRelampago = parts[11] || price || '0,00';

    const difference = Math.max(
      0,
      parseMoney(price) - parseMoney(offerRelampago)
    );

    return {
      name,
      sku,
      cost,
      price,
      profit,
      offerRelampago,
      difference,
      percentage,
      dbId: null,
      foto: null
    };
  }).filter(item => item.name && item.name !== 'Produto sem nome');
}

// =============================================
// SINCRONIZAÇÃO DOS PRODUTOS
// =============================================

async function syncProductsToSupabase() {
  const { data: savedProducts, error } = await supabaseClient
    .from('produtos')
    .select('id, nome, preco_normal, preco_or, foto');

  if (error) throw error;

  const existing = new Map(
    (savedProducts || []).map(item => [item.nome, item])
  );

  for (const product of products) {
    const payload = {
      nome: product.name,
      preco_normal: parseMoney(product.price),
      preco_or: parseMoney(product.offerRelampago)
    };

    const saved = existing.get(product.name);

    if (saved) {
      product.dbId = saved.id;
      product.foto = saved.foto || null;

      const changed =
        Number(saved.preco_normal) !== payload.preco_normal ||
        Number(saved.preco_or) !== payload.preco_or;

      if (changed) {
        const { error: updateError } = await supabaseClient
          .from('produtos')
          .update(payload)
          .eq('id', saved.id);

        if (updateError) throw updateError;
      }
    } else {
      const { data: inserted, error: insertError } = await supabaseClient
        .from('produtos')
        .insert(payload)
        .select('id, foto')
        .single();

      if (insertError) throw insertError;

      product.dbId = inserted.id;
      product.foto = inserted.foto || null;
    }
  }
}

// =============================================
// FOTOS DOS PRODUTOS
// =============================================

function imageToJpeg(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem.'));

    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('Não foi possível abrir esta imagem.'));

      image.onload = () => {
        const scale = Math.min(
          1,
          MAX_IMAGE_SIDE / Math.max(image.width, image.height)
        );

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));

        const context = canvas.getContext('2d');
        if (!context) {
          reject(new Error('Não foi possível processar a imagem.'));
          return;
        }

        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        canvas.toBlob(blob => {
          if (!blob) {
            reject(new Error('Falha ao otimizar a imagem.'));
            return;
          }

          const optimizedReader = new FileReader();
          optimizedReader.onload = () => resolve(optimizedReader.result);
          optimizedReader.onerror = () => reject(new Error('Falha ao preparar a imagem.'));
          optimizedReader.readAsDataURL(blob);
        }, 'image/jpeg', 0.86);
      };

      image.src = reader.result;
    };

    reader.readAsDataURL(file);
  });
}

async function convertHeicIfNeeded(file) {
  const extension = file.name.split('.').pop().toLowerCase();
  const isHeic = ['heic', 'heif'].includes(extension) ||
    ['image/heic', 'image/heif'].includes(file.type);

  if (!isHeic) return file;

  if (typeof window.heic2any !== 'function') {
    throw new Error('Conversor HEIC não carregado. Atualize a página.');
  }

  const converted = await window.heic2any({
    blob: file,
    toType: 'image/jpeg',
    quality: 0.88
  });

  return Array.isArray(converted) ? converted[0] : converted;
}

function applyPhotoToUi(photoUrl, statusText) {
  selectedProduct.foto = photoUrl || null;
  const preview = $('productPhotoPreview');
  if (preview) {
    preview.src = photoUrl || '';
    preview.classList.toggle('hidden', !photoUrl);
  }
  $('photoPlaceholder')?.classList.toggle('hidden', !!photoUrl);
  $('removeProductPhotoBtn')?.classList.toggle('hidden', !photoUrl);
  if ($('photoStatus')) $('photoStatus').textContent = statusText;
  renderProducts();
}

async function saveProductPhoto(file) {
  if (!selectedProduct || !file) return;

  const status = $('photoStatus');
  status.textContent = 'Preparando foto...';

  if (file.size > MAX_IMAGE_SIZE) {
    status.textContent = 'A imagem ultrapassa o limite de 20 MB.';
    return;
  }

  try {
    const converted = await convertHeicIfNeeded(file);
    const optimized = await imageToJpeg(converted);

    const { error } = await supabaseClient
      .from('produtos')
      .update({ foto: optimized })
      .eq('id', selectedProduct.dbId);

    if (error) throw error;

    applyPhotoToUi(optimized, 'Foto salva no Supabase.');
    showToast('Foto salva com sucesso.');
  } catch (error) {
    console.error(error);
    status.textContent = error.message || 'Não foi possível salvar a foto.';
    showToast('Erro ao salvar a foto.');
  }
}

async function saveProductPhotoFromUrl() {
  if (!selectedProduct) return;

  const status = $('photoStatus');
  const urlInput = $('productPhotoUrlInput');
  const rawUrl = (urlInput?.value || '').trim();

  if (selectedProduct.foto) {
    const msg = 'Este produto já possui foto. A foto atual foi mantida.';
    if (status) status.textContent = msg;
    showToast(msg);
    return;
  }

  if (!/^https?:\/\//i.test(rawUrl)) {
    const msg = 'Cole um link direto válido começando por http:// ou https://.';
    if (status) status.textContent = msg;
    showToast(msg);
    return;
  }

  if (!selectedProduct.dbId) {
    showToast('Produto ainda não sincronizado com o Supabase.');
    return;
  }

  const btn = $('savePhotoUrlBtn');
  if (btn) btn.disabled = true;
  if (status) status.textContent = 'Guardando link da foto...';

  try {
    const { error } = await supabaseClient
      .from('produtos')
      .update({ foto: rawUrl })
      .eq('id', selectedProduct.dbId);

    if (error) throw error;

    if (urlInput) urlInput.value = '';
    applyPhotoToUi(rawUrl, 'Link da foto guardado no Supabase.');
    showToast('Foto adicionada com sucesso.');
  } catch (error) {
    console.error(error);
    if (status) status.textContent = error.message || 'Não foi possível guardar o link.';
    showToast('Erro ao guardar o link da foto.');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function removeProductPhoto() {
  if (!selectedProduct) return;

  const { error } = await supabaseClient
    .from('produtos')
    .update({ foto: null })
    .eq('id', selectedProduct.dbId);

  if (error) {
    showToast('Não foi possível remover a foto.');
    return;
  }

  applyPhotoToUi(null, 'Foto removida.');
  showToast('Foto removida.');
}

// =============================================
// CADASTRAR E EXCLUIR PRODUTO
// =============================================

async function postSheetAction(payload) {
  if (!SHEET_WRITE_URL || SHEET_WRITE_URL.includes('COLE_AQUI')) {
    return { ok: true, skipped: true };
  }

  const res = await fetch(SHEET_WRITE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });

  const rawText = await res.text();
  if (!rawText) {
    throw new Error('Resposta vazia do Google Apps Script.');
  }

  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Resposta inválida do Google Apps Script.');
  }

  if (!res.ok || parsed.ok === false) {
    throw new Error(parsed.error || `Falha na planilha (HTTP ${res.status}).`);
  }

  return parsed;
}

async function handleCreateProduct(event) {
  event.preventDefault();

  const name = $('newProdName')?.value.trim() || '';
  const sku = $('newProdSku')?.value.trim() || '';
  const costRaw = $('newProdCost')?.value.trim() || '';
  const cost = parseMoney(costRaw);
  const photoFile = $('newProdPhotoFile')?.files?.[0] || null;
  const photoUrl = ($('newProdPhotoUrl')?.value || '').trim();
  const status = $('newProdStatus');
  const saveBtn = $('saveNewProductBtn');

  if (!name || !sku) {
    if (status) status.textContent = 'Preencha o nome e o SKU.';
    return;
  }

  if (!SHEET_WRITE_URL || SHEET_WRITE_URL.includes('COLE_AQUI')) {
    if (status) status.textContent = 'Configure a URL do Google Apps Script em SHEET_WRITE_URL no app.js.';
    return;
  }

  if (saveBtn) saveBtn.disabled = true;
  if (status) status.textContent = 'Enviando produto para a planilha...';

  try {
    const result = await postSheetAction({ action: 'create', name, sku, cost });

    let finalPhoto = null;
    if (photoFile) {
      const converted = await convertHeicIfNeeded(photoFile);
      finalPhoto = await imageToJpeg(converted);
    } else if (/^https?:\/\//i.test(photoUrl)) {
      finalPhoto = photoUrl;
    }

    await loadProducts();

    if (finalPhoto) {
      const created = products.find(p => p.sku === sku || p.name === name);
      if (created && created.dbId) {
        const { error } = await supabaseClient
          .from('produtos')
          .update({ foto: finalPhoto })
          .eq('id', created.dbId);

        if (!error) {
          created.foto = finalPhoto;
          renderProducts();
        }
      }
    }

    $('newProductForm')?.reset();
    closeDialog($('newProductDialog'));
    showToast(`Produto "${name}" adicionado na linha ${result.row} da planilha!`);
  } catch (error) {
    console.error('Erro ao criar produto:', error);
    if (status) status.textContent = error.message || 'Falha ao cadastrar produto.';
    showToast('Erro ao cadastrar produto.');
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function handleDeleteProduct() {
  if (!selectedProduct) return;

  const product = selectedProduct;
  const confirmMsg = `Tem certeza que deseja excluir "${product.name}" (SKU: ${product.sku}) da planilha e do Supabase?`;
  if (!confirm(confirmMsg)) return;

  const btn = $('deleteProductBtn');
  if (btn) btn.disabled = true;

  try {
    await postSheetAction({
      action: 'delete',
      name: product.name,
      sku: product.sku
    });

    if (product.dbId) {
      const { error } = await supabaseClient
        .from('produtos')
        .delete()
        .eq('id', product.dbId);

      if (error) throw error;
    } else if (product.name) {
      const { error } = await supabaseClient
        .from('produtos')
        .delete()
        .eq('nome', product.name);

      if (error) throw error;
    }

    const key = product.sku || product.name;
    if (Object.prototype.hasOwnProperty.call(customPercents, key)) {
      delete customPercents[key];
      saveCustomPercents();
    }

    closeDialog($('productDialog'));
    selectedProduct = null;
    await loadProducts();
    showToast(`Produto "${product.name}" excluído com sucesso.`);
  } catch (error) {
    console.error('Erro ao excluir produto:', error);
    showToast('Não foi possível excluir o produto: ' + error.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// =============================================
// PRODUTOS NA TELA
// =============================================

function renderProducts() {
  const query = $('searchInput').value.trim().toLocaleLowerCase('pt-BR');
  const filtered = products.filter(item =>
    item.name.toLocaleLowerCase('pt-BR').includes(query) ||
    item.sku.toLocaleLowerCase('pt-BR').includes(query)
  );

  $('productCount').textContent = products.length;
  $('loadingState').classList.add('hidden');
  $('emptyState').classList.toggle('hidden', filtered.length !== 0);

  const fragment = document.createDocumentFragment();

  filtered.forEach((product, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'product-card';

    const photoFrame = document.createElement('span');
    photoFrame.className = 'product-card-photo-box';

    if (product.foto) {
      const img = document.createElement('img');
      img.className = 'product-card-photo';
      img.src = product.foto;
      img.alt = product.name;
      img.loading = 'lazy';
      img.decoding = 'async';
      photoFrame.append(img);
    } else {
      const placeholder = document.createElement('span');
      placeholder.className = 'product-card-placeholder';
      placeholder.textContent = 'Sem foto';
      photoFrame.append(placeholder);
    }

    const info = document.createElement('span');
    info.className = 'product-card-info';

    const name = document.createElement('span');
    name.className = 'product-name';
    name.textContent = product.name;

    const meta = document.createElement('span');
    meta.className = 'product-meta';

    const sku = document.createElement('span');
    sku.className = 'product-sku';
    sku.textContent = `SKU: ${product.sku}`;

    const price = document.createElement('strong');
    price.className = 'product-price';
    price.textContent = money(parseMoney(product.price));

    meta.append(sku, price);
    info.append(name, meta);
    button.append(photoFrame, info);

    button.dataset.productSku = product.sku || '';
    button.dataset.productName = product.name || '';
    button.dataset.productIndex = String(index);

    button.addEventListener('click', () => openProduct(product));

    fragment.append(button);
  });

  $('productGrid').replaceChildren(fragment);

  renderSummary();
}

function findSheetProductById(productId) {
  return products.find(item => item.dbId === productId) || null;
}

function getSheetProfitForSale(sale) {
  const sheetProduct = findSheetProductById(sale.produto_id);
  const qty = Number(sale.quantidade) || 1;

  if (sheetProduct) {
    const normalProfit = getCalculatedNormalProfit(sheetProduct);
    const isOr = String(sale.tipo).toLowerCase() === 'or';
    const discount = isOr
      ? Math.max(0, parseMoney(sheetProduct.price) - parseMoney(sheetProduct.offerRelampago))
      : 0;
    return Math.max(0, (normalProfit - discount) * qty);
  }

  const cost = Number(sale.custo) || 0;
  const price = Number(sale.preco_venda) || 0;
  return (price - cost) * qty;
}

function openProduct(product) {
  if (!product) return;

  const dialog = $('productDialog');
  if (!dialog) {
    console.error('Janela #productDialog não encontrada.');
    showToast('Não foi possível abrir os detalhes do produto. Atualize a página.');
    return;
  }

  selectedProduct = product;

  const setText = (id, value) => {
    const element = $(id);
    if (element) element.textContent = value;
  };

  setText('detailName', product.name || 'Produto sem nome');
  setText('detailSku', `SKU: ${product.sku || 'N/D'}`);

  const cost = parseMoney(product.cost);
  const normalPrice = parseMoney(product.price);
  const effectivePct = getEffectivePercent(product);
  const normalProfit = getCalculatedNormalProfit(product);
  const offerPrice = parseMoney(product.offerRelampago);
  const offerProfit = Math.max(0, normalProfit - Math.max(0, normalPrice - offerPrice));

  setText('detailCost', money(cost));
  setText('detailPercent', formatPercent(effectivePct));
  setText('detailPrice', money(normalPrice));
  setText('detailProfit', money(normalProfit));
  setText('detailOffer', money(offerPrice));
  setText('detailOfferProfit', money(offerProfit));

  const pctInput = $('detailPercentInput');
  if (pctInput) pctInput.value = effectivePct.toFixed(1);

  const feeCheckbox = $('discountFeeCheckbox');
  if (feeCheckbox) feeCheckbox.checked = false;

  const urlInput = $('productPhotoUrlInput');
  if (urlInput) urlInput.value = '';

  setText('photoStatus', product.foto ? 'Este produto já tem foto guardada.' : '');

  const photo = product.foto || '';
  const preview = $('productPhotoPreview');
  if (preview) {
    preview.src = photo;
    preview.classList.toggle('hidden', !photo);
  }

  $('photoPlaceholder')?.classList.toggle('hidden', !!photo);
  $('removeProductPhotoBtn')?.classList.toggle('hidden', !photo);

  const photoInput = $('productPhotoInput');
  if (photoInput) photoInput.value = '';

  openDialog(dialog);
}

// =============================================
// VENDAS SUPABASE E REFLEXO DE DEVOLUÇÕES
// =============================================

async function registerSale(type) {
  if (!selectedProduct) return;

  const isOffer = type === 'or';
  const salePrice = isOffer
    ? parseMoney(selectedProduct.offerRelampago)
    : parseMoney(selectedProduct.price);

  const cost = parseMoney(selectedProduct.cost);
  const fee = $('discountFeeCheckbox').checked;

  if (!selectedProduct.dbId) {
    showToast('Produto ainda não foi sincronizado.');
    return;
  }

  const payload = {
    produto_id: selectedProduct.dbId,
    tipo: isOffer ? 'or' : 'normal',
    quantidade: 1,
    preco_venda: salePrice,
    custo: cost,
    taxa_armazem: fee
  };

  const button = $(isOffer ? 'soldOfferBtn' : 'soldNormalBtn');
  button.disabled = true;

  try {
    const { error } = await supabaseClient
      .from('vendas')
      .insert(payload);

    if (error) throw error;

    closeDialog($('productDialog'));

    showToast(
      `${isOffer ? 'Venda OR' : 'Venda Normal'} registrada` +
      (fee ? ' com taxa de R$ 1,00.' : '.')
    );

    await loadSalesSummary();
  } catch (error) {
    console.error('Erro ao registrar venda:', error);
    showToast('Não foi possível registrar a venda: ' + error.message);
  } finally {
    button.disabled = false;
  }
}

async function fetchSales(monthValue) {
  const range = monthDateRange(monthValue);

  const { data, error } = await supabaseClient
    .from('vendas')
    .select('id, produto_id, tipo, quantidade, preco_venda, custo, taxa_armazem, criada_em, produtos(nome)')
    .gte('criada_em', range.start)
    .lt('criada_em', range.end)
    .order('criada_em', { ascending: true });

  if (error) throw error;
  return data || [];
}

function returnMatchesMonth(item, monthValue) {
  if (!item?.data_compra) return false;
  return String(item.data_compra).slice(0, 7) === monthValue;
}

function getCompletedReturnsForMonth(monthValue) {
  return (returnsCache || []).filter(item =>
    String(item.status).toLowerCase() === 'concluido' &&
    returnMatchesMonth(item, monthValue)
  );
}

function summarizeRows(rows, monthValue = selectedMonthValue()) {
  const base = rows.reduce((summary, sale) => {
    const qty = Number(sale.quantidade) || 0;
    const cost = Number(sale.custo) || 0;
    const price = Number(sale.preco_venda) || 0;
    const profit = getSheetProfitForSale(sale);
    const fee = sale.taxa_armazem ? STORAGE_FEE * qty : 0;
    const isOr = String(sale.tipo).toLowerCase() === 'or';

    summary.count += qty;
    summary.cost += cost * qty;
    summary.revenue += price * qty;
    summary.profit += profit;
    summary.fees += fee;

    if (isOr) {
      summary.orCount += qty;
      summary.orProfit += profit - fee;
    } else {
      summary.normalCount += qty;
      summary.normalProfit += profit - fee;
    }

    return summary;
  }, {
    count: 0,
    cost: 0,
    revenue: 0,
    profit: 0,
    fees: 0,
    normalCount: 0,
    orCount: 0,
    normalProfit: 0,
    orProfit: 0
  });

  const completedReturns = getCompletedReturnsForMonth(monthValue);

  completedReturns.forEach(ret => {
    const qty = Number(ret.quantidade) || 1;
    const cost = Number(ret.custo_unitario) || 0;
    const profit = Number(ret.lucro_unitario) || 0;
    const fee = Number(ret.taxa_unitaria) || 0;

    base.count = Math.max(0, base.count - qty);
    base.cost = Math.max(0, base.cost - cost * qty);
    base.profit = base.profit - (profit + fee) * qty;
  });

  return base;
}

async function loadSalesSummary() {
  try {
    const month = selectedMonthValue();
    const rows = await fetchSales(month);
    salesCache[month] = rows;
    renderSummary();
  } catch (error) {
    console.error('Erro ao carregar vendas:', error);
    showToast('Não foi possível carregar o resumo de vendas.');
  }
}

function renderSummary() {
  const month = selectedMonthValue();
  const summary = summarizeRows(salesCache[month] || [], month);

  $('salesCount').textContent = summary.count;
  $('costTotal').textContent = money(summary.cost);
  $('profitTotal').textContent = money(summary.profit - summary.fees);
  $('currentMonthLabel').textContent = `Mês ${monthKeyFromValue(month)}`;
}

// =============================================
// RELATÓRIO MENSAL
// =============================================

function addReportCell(row, value, className = '') {
  const cell = document.createElement('td');
  cell.textContent = value;
  if (className) cell.className = className;
  row.append(cell);
}

async function openReport() {
  const month = $('reportMonthPicker')?.value || selectedMonthValue();
  const dialog = $('reportDialog');
  const tbody = $('reportRows');

  if (!dialog || !tbody) {
    console.error('Elementos do relatório não encontrados no HTML.');
    showToast('Não foi possível abrir o relatório. Atualize a página.');
    return;
  }

  openDialog(dialog);
  tbody.innerHTML = '';
  $('reportEmpty')?.classList.add('hidden');

  if ($('reportMonth')) {
    $('reportMonth').textContent = monthLabel(month);
  }

  try {
    const rows = await fetchSales(month);
    tbody.innerHTML = '';
    $('reportEmpty')?.classList.toggle('hidden', rows.length > 0);

    rows.forEach(sale => {
      const qty = Number(sale.quantidade) || 0;
      const cost = (Number(sale.custo) || 0) * qty;
      const revenue = (Number(sale.preco_venda) || 0) * qty;
      const grossProfit = getSheetProfitForSale(sale);
      const fees = sale.taxa_armazem ? STORAGE_FEE * qty : 0;
      const netProfit = grossProfit - fees;
      const isOr = String(sale.tipo).toLowerCase() === 'or';

      const tr = document.createElement('tr');
      addReportCell(tr, sale.produtos?.nome || `Produto ${sale.produto_id}`);
      addReportCell(tr, isOr ? 'OR' : 'Normal', isOr ? 'type-or' : 'type-normal');
      addReportCell(tr, String(qty));
      addReportCell(tr, money(cost));
      addReportCell(tr, money(revenue));
      addReportCell(tr, money(grossProfit), 'positive');
      addReportCell(tr, money(fees), 'negative');
      addReportCell(tr, money(netProfit), netProfit >= 0 ? 'positive' : 'negative');
      tbody.append(tr);
    });

    const summary = summarizeRows(rows, month);
    const onlyNormalSold = summary.normalCount > 0 && summary.orCount === 0;
    const orCard = $('reportOrCard');
    const orLabel = $('reportOrLabel');
    const netProfitEl = $('reportNetProfit');

    if ($('reportUnits')) $('reportUnits').textContent = summary.count;
    if ($('reportCost')) $('reportCost').textContent = money(summary.cost);
    if ($('reportRevenue')) $('reportRevenue').textContent = money(summary.revenue);
    if ($('reportProfit')) $('reportProfit').textContent = money(summary.profit - summary.fees);
    if ($('reportFees')) $('reportFees').textContent = money(summary.fees);

    if (orCard) {
      orCard.classList.toggle('hidden', onlyNormalSold);
    }

    if (orLabel) {
      orLabel.textContent = 'Venda OR';
      orLabel.classList.add('or-highlight');
    }

    if (netProfitEl) {
      const displayValue = onlyNormalSold
        ? summary.normalProfit
        : (summary.profit - summary.fees);
      netProfitEl.textContent = money(displayValue);
      netProfitEl.classList.add('or-highlight');
    }

    if ($('reportMonth')) {
      $('reportMonth').textContent = monthLabel(month);
    }

    salesCache[month] = rows;
  } catch (error) {
    console.error('Erro ao carregar relatório:', error);
    $('reportEmpty')?.classList.remove('hidden');
    showToast('Relatório aberto, mas não foi possível carregar as vendas: ' + error.message);
  }
}

async function resetSelectedMonth() {
  const month = selectedMonthValue();
  const readable = monthLabel(month);

  if (!confirm(`Tem certeza que deseja apagar todas as vendas de ${readable}? Essa ação não poderá ser desfeita.`)) {
    return;
  }

  const range = monthDateRange(month);

  const { error } = await supabaseClient
    .from('vendas')
    .delete()
    .gte('criada_em', range.start)
    .lt('criada_em', range.end);

  if (error) {
    showToast('Não foi possível zerar o mês: ' + error.message);
    return;
  }

  delete salesCache[month];
  showToast(`Vendas de ${readable} foram zeradas.`);
  await loadSalesSummary();
  await openReport();
}

// =============================================
// CONTROLE DE DEVOLUÇÃO
// =============================================

function findProductFromReturnInput(rawValue) {
  if (selectedReturnProduct && selectedReturnProduct.name === rawValue) {
    return selectedReturnProduct;
  }

  const term = String(rawValue || '').trim().toLocaleLowerCase('pt-BR');
  if (!term) return null;

  return (
    products.find(item => item.name.toLocaleLowerCase('pt-BR') === term) ||
    products.find(item => item.sku.toLocaleLowerCase('pt-BR') === term) ||
    products.find(item =>
      item.name.toLocaleLowerCase('pt-BR').includes(term) ||
      item.sku.toLocaleLowerCase('pt-BR').includes(term)
    ) ||
    null
  );
}

function updateReturnProductMeta(product = null) {
  const meta = $('returnProductMeta');
  if (!meta) return;

  if (!product) {
    meta.classList.remove('selected');
    meta.textContent = 'Selecione um produto da lista para puxar automaticamente o custo e o lucro.';
    return;
  }

  const cost = parseMoney(product.cost);
  const profit = parseMoney(product.profit);
  const price = parseMoney(product.price);
  meta.classList.add('selected');
  meta.textContent = `Produto selecionado · SKU: ${product.sku} · Preço: ${money(price)} · Custo: ${money(cost)} · Lucro base: ${money(profit)}`;
}

function hideReturnDropdown() {
  $('returnProductDropdown')?.classList.add('hidden');
}

function renderReturnProductDropdown(filterText = '') {
  const dropdown = $('returnProductDropdown');
  if (!dropdown) return;

  const query = String(filterText || '').trim().toLocaleLowerCase('pt-BR');
  const matches = products
    .filter(item =>
      !query ||
      item.name.toLocaleLowerCase('pt-BR').includes(query) ||
      item.sku.toLocaleLowerCase('pt-BR').includes(query)
    )
    .slice(0, 30);

  dropdown.innerHTML = '';

  if (!matches.length) {
    dropdown.classList.add('hidden');
    return;
  }

  matches.forEach(product => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'return-dropdown-item';

    const nameEl = document.createElement('span');
    nameEl.className = 'return-dropdown-name';
    nameEl.textContent = product.name;

    const metaEl = document.createElement('span');
    metaEl.className = 'return-dropdown-meta';
    metaEl.textContent = `${product.sku} · Custo ${money(parseMoney(product.cost))} · Lucro ${money(parseMoney(product.profit))}`;

    btn.append(nameEl, metaEl);
    btn.addEventListener('mousedown', event => {
      event.preventDefault();
      selectedReturnProduct = product;
      const input = $('returnProductSearch');
      if (input) input.value = product.name;
      updateReturnProductMeta(product);
      hideReturnDropdown();
    });

    dropdown.append(btn);
  });

  dropdown.classList.remove('hidden');
}

function handleReturnProductInput() {
  const input = $('returnProductSearch');
  const value = input?.value || '';
  selectedReturnProduct = findProductFromReturnInput(value);
  updateReturnProductMeta(selectedReturnProduct);
  renderReturnProductDropdown(value);
}

function syncReturnSwitchLabel() {
  const checkbox = $('returnStatusSwitch');
  const label = $('returnStatusText');
  if (!checkbox || !label) return;

  const done = checkbox.checked;
  label.textContent = done ? 'Concluído' : 'Em andamento';
  label.classList.toggle('done', done);
}

function clearReturnForm() {
  $('returnForm')?.reset();
  selectedReturnProduct = null;
  hideReturnDropdown();

  const buyInput = $('returnBuyDate');
  if (buyInput) {
    buyInput.value = new Date().toISOString().slice(0, 10);
  }
  const checkbox = $('returnStatusSwitch');
  if (checkbox) checkbox.checked = false;
  syncReturnSwitchLabel();
  updateReturnProductMeta(null);
}

async function loadReturns() {
  try {
    const { data, error } = await supabaseClient
      .from('devolucoes')
      .select('*')
      .order('criada_em', { ascending: false });

    if (error) throw error;

    returnsCache = data || [];
    returnsLoaded = true;
    renderReturnsList();
    renderSummary();
  } catch (error) {
    console.error('Erro ao carregar devoluções:', error);
  }
}

function formatIsoDateBr(isoDate) {
  if (!isoDate) return '—';
  const parts = String(isoDate).slice(0, 10).split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : isoDate;
}

function renderReturnsList() {
  const tbody = $('returnsList');
  const empty = $('returnsEmpty');
  const badge = $('returnsCountBadge');
  const summaryChip = $('returnsSummaryChip');
  if (!tbody) return;

  const completedCount = returnsCache.filter(
    item => String(item.status).toLowerCase() === 'concluido'
  ).length;

  if (badge) {
    badge.textContent = `${returnsCache.length} ${returnsCache.length === 1 ? 'registro' : 'registros'}`;
  }
  if (summaryChip) {
    summaryChip.textContent = `${completedCount} ${completedCount === 1 ? 'concluída' : 'concluídas'}`;
  }

  tbody.innerHTML = '';

  if (empty) {
    empty.classList.toggle('hidden', returnsCache.length > 0);
  }

  returnsCache.forEach(item => {
    const isDone = String(item.status).toLowerCase() === 'concluido';

    const tr = document.createElement('tr');

    const tdProd = document.createElement('td');
    tdProd.className = 'ret-prod-cell';
    tdProd.textContent = item.produto_nome || 'Produto';
    if (item.produto_sku) {
      const skuSmall = document.createElement('small');
      skuSmall.style.display = 'block';
      skuSmall.style.color = '#b0b0b0';
      skuSmall.style.fontWeight = '400';
      skuSmall.textContent = `SKU: ${item.produto_sku}`;
      tdProd.append(skuSmall);
    }

    const tdPerson = document.createElement('td');
    tdPerson.className = 'ret-sub-cell';

    const orderStrong = document.createElement('strong');
    orderStrong.style.display = 'block';
    orderStrong.style.color = 'var(--orange-light)';
    orderStrong.style.fontSize = '14px';
    orderStrong.style.letterSpacing = '0.3px';
    orderStrong.textContent = `Pedido: ${item.numero_pedido || '—'}`;

    const personSmall = document.createElement('small');
    personSmall.style.marginTop = '2px';
    personSmall.textContent = item.cliente_nome || '—';

    tdPerson.append(orderStrong, personSmall);

    const tdBuy = document.createElement('td');
    tdBuy.style.whiteSpace = 'nowrap';
    tdBuy.textContent = formatIsoDateBr(item.data_compra);

    const tdDev = document.createElement('td');
    tdDev.style.whiteSpace = 'nowrap';
    tdDev.textContent = item.data_devolucao ? formatIsoDateBr(item.data_devolucao) : 'Pendente';

    const tdImpact = document.createElement('td');
    tdImpact.className = 'ret-sub-cell';
    tdImpact.style.whiteSpace = 'nowrap';
    tdImpact.innerHTML = `Custo: <strong class="negative">${money(item.custo_unitario)}</strong><small>Lucro: ${money(item.lucro_unitario)}</small>`;

    const tdStatus = document.createElement('td');
    tdStatus.style.whiteSpace = 'nowrap';

    const switchWrap = document.createElement('label');
    switchWrap.className = 'switch-control';

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = isDone;
    toggle.addEventListener('change', () => toggleReturnStatus(item.id, toggle.checked));

    const slider = document.createElement('span');
    slider.className = 'switch-slider';

    const cap = document.createElement('span');
    cap.className = `switch-caption ${isDone ? 'positive' : ''}`;
    cap.textContent = isDone ? 'Concluído' : 'Em andamento';

    switchWrap.append(toggle, slider, cap);
    tdStatus.append(switchWrap);

    const tdAction = document.createElement('td');
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'return-mini-btn';
    delBtn.textContent = 'Excluir';
    delBtn.addEventListener('click', () => deleteReturn(item.id));
    tdAction.append(delBtn);

    tr.append(tdProd, tdPerson, tdBuy, tdDev, tdImpact, tdStatus, tdAction);
    tbody.append(tr);
  });
}

async function saveReturn(event) {
  event.preventDefault();

  const rawProduct = $('returnProductSearch')?.value.trim() || '';
  const matchedProduct = findProductFromReturnInput(rawProduct);
  const customerName = $('returnCustomerName')?.value.trim() || '';
  const orderNumber = $('returnOrderNumber')?.value.trim() || '';
  const buyDate = $('returnBuyDate')?.value || '';
  const returnDate = $('returnDate')?.value || null;
  const isDone = Boolean($('returnStatusSwitch')?.checked);

  if (!rawProduct || !customerName || !orderNumber || !buyDate) {
    showToast('Preencha produto, nome da pessoa, número do pedido e data da compra.');
    return;
  }

  const productName = matchedProduct ? matchedProduct.name : rawProduct;
  const costUnit = matchedProduct ? parseMoney(matchedProduct.cost) : 0;
  const profitUnit = matchedProduct ? parseMoney(matchedProduct.profit) : 0;

  const payload = {
    produto_nome: productName,
    produto_sku: matchedProduct?.sku || null,
    produto_id: matchedProduct?.dbId || null,
    cliente_nome: customerName,
    numero_pedido: orderNumber,
    data_compra: buyDate,
    data_devolucao: returnDate || null,
    status: isDone ? 'concluido' : 'em_andamento',
    quantidade: 1,
    custo_unitario: costUnit,
    lucro_unitario: profitUnit,
    taxa_unitaria: 0
  };

  const saveBtn = $('saveReturnBtn');
  if (saveBtn) saveBtn.disabled = true;

  try {
    const { error } = await supabaseClient
      .from('devolucoes')
      .insert(payload);

    if (error) throw error;

    showToast(
      isDone
        ? 'Devolução salva como Concluído e refletida na gestão.'
        : 'Devolução salva como Em andamento.'
    );

    clearReturnForm();
    await loadReturns();
  } catch (error) {
    console.error('Erro ao salvar devolução:', error);
    showToast('Não foi possível salvar a devolução: ' + error.message);
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
}

async function toggleReturnStatus(id, isDone) {
  const newStatus = isDone ? 'concluido' : 'em_andamento';
  const todayStr = new Date().toISOString().slice(0, 10);

  const updates = { status: newStatus };
  if (isDone) {
    const current = returnsCache.find(item => item.id === id);
    if (current && !current.data_devolucao) {
      updates.data_devolucao = todayStr;
    }
  }

  const { error } = await supabaseClient
    .from('devolucoes')
    .update(updates)
    .eq('id', id);

  if (error) {
    showToast('Não foi possível alterar o status: ' + error.message);
    await loadReturns();
    return;
  }

  showToast(
    isDone
      ? 'Status alterado para Concluído: valores refletidos na gestão.'
      : 'Status alterado para Em andamento.'
  );
  await loadReturns();
}

async function deleteReturn(id) {
  if (!confirm('Deseja excluir este registro de devolução?')) return;

  const { error } = await supabaseClient
    .from('devolucoes')
    .delete()
    .eq('id', id);

  if (error) {
    showToast('Não foi possível excluir a devolução: ' + error.message);
    return;
  }

  showToast('Devolução excluída.');
  await loadReturns();
}

function openReturnsDialog() {
  const dialog = $('returnsDialog');
  if (!dialog) return;

  if (!$('returnBuyDate')?.value) {
    $('returnBuyDate').value = new Date().toISOString().slice(0, 10);
  }
  syncReturnSwitchLabel();
  hideReturnDropdown();
  openDialog(dialog);

  if (!returnsLoaded) {
    loadReturns();
  } else {
    renderReturnsList();
  }
}

// =============================================
// CARREGAMENTO DA PLANILHA
// =============================================

async function loadProducts() {
  $('loadingState').classList.remove('hidden');
  $('emptyState').classList.add('hidden');
  $('productGrid').innerHTML = '';
  $('messageBox').classList.add('hidden');
  setConnection('Conectando à planilha...');

  try {
    const response = await fetch(SHEET_CSV_URL, {
      cache: 'no-store'
    });

    if (!response.ok) {
      throw new Error(`A planilha respondeu com status ${response.status}.`);
    }

    const csv = await response.text();
    const loaded = mapSheetRows(csv);

    if (!loaded.length) {
      throw new Error('Nenhum produto foi reconhecido na planilha.');
    }

    products = loaded;
    await syncProductsToSupabase();
    setConnection('Planilha e Supabase conectados', true);
    renderProducts();
  } catch (error) {
    console.error('Erro ao carregar produtos:', error);
    $('loadingState').classList.add('hidden');
    $('emptyState').classList.remove('hidden');
    $('messageBox').textContent =
      `Não foi possível carregar ou sincronizar os produtos: ${error.message}`;
    $('messageBox').classList.remove('hidden');
    setConnection('Falha na conexão');
  }
}

function importCsv(file) {
  if (!file) return;

  const reader = new FileReader();

  reader.onload = async () => {
    try {
      const loaded = mapSheetRows(String(reader.result || ''));
      if (!loaded.length) {
        throw new Error('Não encontrei produtos neste CSV.');
      }

      products = loaded;
      await syncProductsToSupabase();
      setConnection('CSV sincronizado com Supabase', true);
      $('messageBox').textContent =
        `${loaded.length} produtos importados e sincronizados.`;
      $('messageBox').classList.remove('hidden');
      renderProducts();
      showToast('Produtos sincronizados com sucesso.');
    } catch (error) {
      console.error(error);
      $('messageBox').textContent = error.message;
      $('messageBox').classList.remove('hidden');
    }
  };

  reader.onerror = () => showToast('Não foi possível ler o arquivo CSV.');
  reader.readAsText(file, 'UTF-8');
}

// =============================================
// EVENTOS
// =============================================

function bindEvent(id, eventName, handler) {
  const element = $(id);
  if (!element) {
    console.warn(`Elemento #${id} não encontrado; evento ${eventName} ignorado.`);
    return;
  }

  element.addEventListener(eventName, handler);
}

bindEvent('loginForm', 'submit', login);
bindEvent('createAccountBtn', 'click', createAccount);
bindEvent('recoverPasswordBtn', 'click', recoverPassword);
bindEvent('logoutBtn', 'click', logout);
bindEvent('searchInput', 'input', renderProducts);
bindEvent('refreshBtn', 'click', loadProducts);

bindEvent('openNewProductBtn', 'click', () => {
  if ($('newProdStatus')) $('newProdStatus').textContent = '';
  openDialog($('newProductDialog'));
});
bindEvent('closeNewProductX', 'click', () => closeDialog($('newProductDialog')));
bindEvent('closeNewProductBtn', 'click', () => closeDialog($('newProductDialog')));
bindEvent('newProductForm', 'submit', handleCreateProduct);
bindEvent('deleteProductBtn', 'click', handleDeleteProduct);

bindEvent('csvInput', 'change', event => {
  importCsv(event.target.files[0]);
  event.target.value = '';
});

bindEvent('saveProductPercentBtn', 'click', async () => {
  if (!selectedProduct) return;
  const raw = $('detailPercentInput')?.value;
  const pct = Number.parseFloat(String(raw ?? '').replace(',', '.'));
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    showToast('Informe uma porcentagem válida entre 0 e 100.');
    return;
  }

  const btn = $('saveProductPercentBtn');
  if (btn) btn.disabled = true;

  try {
    await postSheetAction({
      action: 'updatePercent',
      all: false,
      name: selectedProduct.name,
      sku: selectedProduct.sku,
      percentage: pct
    });

    const key = selectedProduct.sku || selectedProduct.name;
    customPercents[key] = pct;
    saveCustomPercents();

    await loadProducts();
    const updated = products.find(
      p => (selectedProduct.sku && p.sku === selectedProduct.sku) || p.name === selectedProduct.name
    );
    if (updated) {
      openProduct(updated);
    }
    showToast(`Porcentagem de "${selectedProduct.name}" atualizada na planilha para ${formatPercent(pct)}.`);
  } catch (error) {
    console.error('Erro ao atualizar porcentagem na planilha:', error);
    showToast('Não foi possível atualizar na planilha: ' + error.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

bindEvent('applyGlobalPercentBtn', 'click', async () => {
  const raw = $('globalPercentInput')?.value;
  const pct = Number.parseFloat(String(raw ?? '').replace(',', '.'));
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    showToast('Digite uma porcentagem válida entre 0 e 100.');
    return;
  }

  const btn = $('applyGlobalPercentBtn');
  if (btn) btn.disabled = true;

  try {
    await postSheetAction({
      action: 'updatePercent',
      all: true,
      percentage: pct
    });

    products.forEach(p => {
      const key = p.sku || p.name;
      customPercents[key] = pct;
    });
    saveCustomPercents();

    await loadProducts();
    showToast(`Porcentagem de todos os produtos atualizada na planilha para ${formatPercent(pct)}.`);
  } catch (error) {
    console.error('Erro ao atualizar porcentagem global na planilha:', error);
    showToast('Não foi possível atualizar todos na planilha: ' + error.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

bindEvent('resetGlobalPercentBtn', 'click', () => {
  customPercents = {};
  saveCustomPercents();
  if ($('globalPercentInput')) $('globalPercentInput').value = '';
  renderSummary();
  showToast('Porcentagens restauradas para os valores originais da planilha.');
});

bindEvent('dashboardMonth', 'change', async () => {
  await loadSalesSummary();
});

bindEvent('openReportBtn', 'click', openReport);
bindEvent('openReturnsBtn', 'click', openReturnsDialog);

if ($('reportMonthPicker')) {
  bindEvent('reportMonthPicker', 'change', openReport);
}

bindEvent('closeReportBtn', 'click', () => closeDialog($('reportDialog')));
bindEvent('closeReportX', 'click', () => closeDialog($('reportDialog')));
bindEvent('resetMonthBtn', 'click', resetSelectedMonth);

bindEvent('closeReturnsBtn', 'click', () => closeDialog($('returnsDialog')));
bindEvent('closeReturnsX', 'click', () => closeDialog($('returnsDialog')));
bindEvent('returnForm', 'submit', saveReturn);
bindEvent('clearReturnFormBtn', 'click', clearReturnForm);
bindEvent('returnProductSearch', 'input', handleReturnProductInput);
bindEvent('returnProductSearch', 'focus', () => renderReturnProductDropdown($('returnProductSearch')?.value || ''));
bindEvent('returnProductSearch', 'blur', () => setTimeout(hideReturnDropdown, 150));
bindEvent('returnStatusSwitch', 'change', syncReturnSwitchLabel);

bindEvent('soldNormalBtn', 'click', () => registerSale('normal'));
bindEvent('soldOfferBtn', 'click', () => registerSale('or'));

document.querySelectorAll('#productDialog .dialog-close, #productDialog .close-detail').forEach(btn => {
  btn.addEventListener('click', event => {
    event.preventDefault();
    closeDialog($('productDialog'));
  });
});

['productDialog', 'reportDialog', 'returnsDialog', 'newProductDialog'].forEach(dialogId => {
  const dialog = $(dialogId);
  if (!dialog) return;

  dialog.addEventListener('click', event => {
    if (event.target === dialog) {
      closeDialog(dialog);
    }
  });

  dialog.addEventListener('close', () => {
    dialog.classList.remove('open');
  });
});

bindEvent('productPhotoInput', 'change', event => {
  saveProductPhoto(event.target.files[0]);
  event.target.value = '';
});

bindEvent('savePhotoUrlBtn', 'click', saveProductPhotoFromUrl);
bindEvent('removeProductPhotoBtn', 'click', removeProductPhoto);

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  $('installBtn')?.classList.remove('hidden');
});

bindEvent('installBtn', 'click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $('installBtn')?.classList.add('hidden');
});

// =============================================
// INÍCIO DO APLICATIVO
// =============================================

async function startApp() {
  const queryParams = new URLSearchParams(window.location.search);
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const callbackError = queryParams.get('error_description') || hashParams.get('error_description');
  const callbackErrorCode = queryParams.get('error_code') || hashParams.get('error_code');
  const recoveryFlowRequested = queryParams.get('flow') === 'recovery' || hashParams.get('type') === 'recovery';
  const hasRecoveryCode = queryParams.has('code') && recoveryFlowRequested;
  const hasRecoveryToken = hashParams.has('access_token') && hashParams.get('type') === 'recovery';
  const hasRecoveryTokenHash = queryParams.has('token_hash') && (queryParams.get('type') === 'recovery' || recoveryFlowRequested);
  const recoveryCallbackPresent = hasRecoveryCode || hasRecoveryToken || hasRecoveryTokenHash;

  passwordRecoveryActive = recoveryFlowRequested;

  try {
    initializeSupabase();

    supabaseClient.auth.onAuthStateChange((event, session) => {
      currentUser = session?.user || null;

      if (event === 'PASSWORD_RECOVERY') {
        passwordRecoveryActive = true;
        showPasswordReset();
        return;
      }

      if (passwordRecoveryActive || recoveryCallbackPresent) {
        if (currentUser && recoveryCallbackPresent) showPasswordReset();
        return;
      }

      if (currentUser) {
        showApp();
      } else if (appVisible) {
        showLogin();
      }
    });

    if (callbackError || callbackErrorCode) {
      passwordRecoveryActive = false;
      currentUser = null;
      await supabaseClient.auth.signOut();
      showLogin();
      showAuthMessage(
        callbackErrorCode === 'otp_expired'
          ? 'Este link expirou ou já foi utilizado. Solicite um novo e-mail e abra o link mais recente apenas uma vez.'
          : `Não foi possível validar o link: ${callbackError || callbackErrorCode}`,
        true
      );
      window.history.replaceState({}, document.title, window.location.pathname);
      return;
    }

    if (hasRecoveryTokenHash) {
      const { error: verifyError } = await supabaseClient.auth.verifyOtp({
        token_hash: queryParams.get('token_hash'),
        type: 'recovery'
      });

      if (verifyError) {
        passwordRecoveryActive = false;
        currentUser = null;
        showLogin();
        showAuthMessage(
          verifyError.code === 'otp_expired'
            ? 'Este link expirou ou já foi utilizado. Solicite um novo e-mail.'
            : 'Não foi possível validar o link de recuperação: ' + verifyError.message,
          true
        );
        window.history.replaceState({}, document.title, window.location.pathname);
        return;
      }
    }

    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    currentUser = data.session?.user || null;

    if (recoveryCallbackPresent || recoveryFlowRequested) {
      if (currentUser && recoveryCallbackPresent) {
        passwordRecoveryActive = true;
        showPasswordReset();
      } else {
        passwordRecoveryActive = false;
        showLogin();
        showAuthMessage(
          'O link abriu o aplicativo, mas não trouxe um código válido de recuperação. Solicite um novo e-mail.',
          true
        );
      }
      return;
    }

    if (currentUser) showApp();
    else showLogin();
  } catch (error) {
    console.error('Falha na inicialização:', error);
    passwordRecoveryActive = false;
    showLogin();
    showAuthMessage(error.message, true);
  }
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(error => {
      console.warn('Service Worker não registrado:', error);
    });
  });
}

startApp();
