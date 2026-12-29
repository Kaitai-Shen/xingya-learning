const subjects = {
  math: { name: '数学', icon: '∑', color: '#dfefe2', ink: '#579269', description: '解开数字里的小秘密', subtitle: '一道一道来，找到属于你的解题思路。', prompts: ['分数的加减法怎么做？', '应用题读不懂怎么办？', '帮我理解什么是面积'] },
  chinese: { name: '语文', icon: '文', color: '#faead5', ink: '#d69a55', description: '在文字里发现大世界', subtitle: '读故事、学表达，让想法慢慢发芽。', prompts: ['怎么写好一篇作文？', '帮我理解一个成语', '阅读题应该怎么思考？'] },
  english: { name: '英语', icon: 'Aa', color: '#e4eafa', ink: '#7b93c6', description: '勇敢开口，认识新朋友', subtitle: '从一个单词开始，轻松探索英语世界。', prompts: ['怎么记住新单词？', '教我用英语介绍自己', 'a 和 an 有什么区别？'] }
};
const $ = selector => document.querySelector(selector);
const nav = $('#subjectNav');
const cards = $('#cards');
let currentSubject = null;
let conversationHistory = [];
let models = [];
let selectedModel = '';
let activeRequest = null;
let lastFailed = null;
let conversationVersion = 0;
let requestNumber = 0;

Object.entries(subjects).forEach(([key, subject], index) => {
  const navButton = document.createElement('button');
  navButton.className = 'subject-link';
  navButton.innerHTML = `<span class="nav-dot" style="background:${subject.ink}"></span>${subject.name}<small>↗</small>`;
  navButton.addEventListener('click', () => openSubject(key));
  nav.append(navButton);

  const card = document.createElement('button');
  card.className = 'card';
  card.innerHTML = `<div class="card-top"><span class="subject-icon" style="background:${subject.color};color:${subject.ink}">${subject.icon}</span><span class="card-number">0${index + 1} / 学科</span></div><h3>${subject.name}</h3><p>${subject.description}</p><div class="card-bottom"><span>一起开始探索</span><span class="arrow">↗</span></div>`;
  card.addEventListener('click', () => openSubject(key));
  cards.append(card);
});

function setConnection(state, topText, chatText) {
  const pill = $('#serviceStatus');
  pill.dataset.state = state;
  $('#serviceStatusText').textContent = topText;
  $('#chatDot').dataset.state = state;
  $('#chatStatus').textContent = chatText;
}

function setServiceNotice(text, allowReconnect = false) {
  const notice = $('#serviceNotice');
  const content = $('#serviceMessage');
  content.textContent = text;
  notice.querySelector('.reconnect-button')?.remove();
  if (allowReconnect) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reconnect-button';
    button.textContent = '再连接一次';
    button.addEventListener('click', loadModels);
    notice.append(button);
  }
  notice.hidden = false;
}

function renderModels() {
  const menu = $('#modelMenu');
  menu.replaceChildren();
  models.forEach(model => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'model-option';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', String(model.id === selectedModel));
    option.dataset.modelId = model.id;
    const name = document.createElement('span');
    name.className = 'model-option-name';
    name.textContent = model.name;
    const check = document.createElement('span');
    check.className = 'model-check';
    check.textContent = model.id === selectedModel ? '✓' : '';
    option.append(name, check);
    option.addEventListener('click', () => {
      if (activeRequest) return;
      selectedModel = model.id;
      $('#modelLabel').textContent = model.name;
      $('#modelButton').setAttribute('aria-expanded', 'false');
      menu.hidden = true;
      renderModels();
      $('#messageInput').focus();
    });
    menu.append(option);
  });
  $('#modelButton').disabled = models.length === 0 || Boolean(activeRequest);
  $('#modelLabel').textContent = models.find(model => model.id === selectedModel)?.name ?? '没有可用模型';
}

async function loadModels() {
  const button = $('#modelButton');
  button.disabled = true;
  $('#modelLabel').textContent = '正在读取模型…';
  setConnection('loading', '正在连接学伴', '正在连接');
  try {
    const response = await fetch('/api/models', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('models unavailable');
    const payload = await response.json();
    const nextModels = Array.isArray(payload?.models)
      ? payload.models.filter(model => model && typeof model.id === 'string' && model.id && typeof model.name === 'string' && model.name)
      : [];
    if (nextModels.length === 0) {
      models = [];
      selectedModel = '';
      renderModels();
      setConnection('warning', '还没有可用模型', '暂时没有模型');
      setServiceNotice('现在还没有找到可用的免费模型。可以确认 OpenCode 已经准备好，再点“再连接一次”。', true);
      return;
    }
    models = nextModels;
    if (!models.some(model => model.id === selectedModel)) selectedModel = models[0].id;
    renderModels();
    setConnection('ready', '学伴已连接', '可以开始学习');
    setServiceNotice('学伴已经准备好了。AI 也可能会出错，重要内容请和课本一起确认。');
  } catch {
    models = [];
    selectedModel = '';
    renderModels();
    setConnection('warning', '暂时连不上', '还没有连上');
    setServiceNotice('本地学伴暂时没有连上。请确认启动了学习程序，再点“再连接一次”。你写好的问题不会丢。', true);
  }
}

function addMessage(text, role = 'assistant') {
  const message = document.createElement('div');
  message.className = `message ${role}`;
  if (role === 'assistant') {
    const avatar = document.createElement('span');
    avatar.className = 'message-avatar';
    avatar.textContent = '✳';
    message.append(avatar);
  }
  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  bubble.textContent = text;
  message.append(bubble);
  $('#messages').append(message);
  $('#messages').scrollTop = $('#messages').scrollHeight;
  return { message, bubble };
}

function openSubject(key) {
  stopRequest(true);
  currentSubject = key;
  const subject = subjects[key];
  $('#homeView').hidden = true;
  $('#chatView').hidden = false;
  $('#crumb').textContent = `${subject.name}学习`;
  $('#chatTitle').textContent = `一起学${subject.name}吧`;
  $('#chatSubtitle').textContent = subject.subtitle;
  $('#chatBadge').textContent = subject.icon;
  $('#chatBadge').style.cssText = `background:${subject.color};color:${subject.ink}`;
  $('#homeBtn').classList.remove('active');
  document.querySelectorAll('.subject-link').forEach((item, index) => item.classList.toggle('selected', Object.keys(subjects)[index] === key));
  resetConversation();
  window.scrollTo(0, 0);
}

function goHome() {
  stopRequest(true);
  conversationVersion++;
  currentSubject = null;
  $('#homeView').hidden = false;
  $('#chatView').hidden = true;
  $('#crumb').textContent = '学习首页';
  $('#homeBtn').classList.add('active');
  document.querySelectorAll('.subject-link').forEach(item => item.classList.remove('selected'));
}

function resetConversation() {
  stopRequest(true);
  conversationVersion++;
  conversationHistory = [];
  lastFailed = null;
  $('#messages').replaceChildren();
  $('#notice').hidden = true;
  $('#messageInput').value = '';
  addMessage(`你好呀！我是星芽学伴。✦\n\n这里是${subjects[currentSubject].name}学习空间。你可以点下面的问题试试看，也可以写下自己的问题。`);
  const suggestions = $('#suggestions');
  suggestions.replaceChildren();
  subjects[currentSubject].prompts.forEach(text => {
    const button = document.createElement('button');
    button.textContent = `${text} ↗`;
    button.addEventListener('click', () => { $('#messageInput').value = text; $('#messageInput').focus(); });
    suggestions.append(button);
  });
}

function showChatNotice(text, retryQuestion = '') {
  const notice = $('#notice');
  notice.replaceChildren();
  const message = document.createElement('span');
  message.textContent = text;
  notice.append(message);
  if (retryQuestion) {
    const retryButton = document.createElement('button');
    retryButton.type = 'button';
    retryButton.textContent = '再试一次';
    retryButton.addEventListener('click', () => {
      if (!lastFailed || lastFailed.question !== retryQuestion) return;
      const previousBubble = lastFailed.bubble;
      if (previousBubble?.isConnected) previousBubble.closest('.message')?.remove();
      send(retryQuestion, true);
    });
    notice.append(retryButton);
  }
  notice.hidden = false;
}

function setRequestControls(request) {
  const sending = Boolean(request);
  $('#chatForm .send').disabled = sending;
  $('#modelButton').disabled = sending || models.length === 0;
  $('#stopBtn').hidden = !sending;
  $('#stopBtn').disabled = false;
}

function stopRequest(silent = false) {
  if (!activeRequest) return;
  const request = activeRequest;
  request.silent = silent;
  request.controller.abort();
  $('#modelMenu').hidden = true;
  $('#modelButton').setAttribute('aria-expanded', 'false');
  if (silent) {
    activeRequest = null;
    setRequestControls(null);
    $('#modelButton').disabled = models.length === 0;
  } else {
    $('#stopBtn').disabled = true;
  }
}

async function readChatStream(response, request) {
  if (!response.body) throw new Error('stream unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let complete = false;
  let answer = '';

  const makeChatError = code => {
    const error = new Error('chat failed');
    error.code = typeof code === 'string' ? code : 'upstream';
    return error;
  };

  const consumeLine = line => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === 'delta') {
      if (typeof event.text !== 'string') throw new Error('invalid response');
      answer += event.text;
      request.bubble.textContent = answer;
      request.bubble.classList.remove('thinking');
      $('#messages').scrollTop = $('#messages').scrollHeight;
    } else if (event.type === 'done') {
      complete = true;
    } else if (event.type === 'error') {
      throw makeChatError(event.code);
    }
  };

  while (!complete) {
    const { value, done } = await reader.read();
    if (request !== activeRequest) return answer;
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) consumeLine(buffer);
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      consumeLine(line);
      if (complete) break;
    }
  }
  if (complete) await reader.cancel().catch(() => {});
  if (!complete || !answer.trim()) throw new Error('incomplete response');
  return answer;
}

async function send(question, retry = false) {
  const text = question.trim();
  if (!text || activeRequest || !currentSubject) return;
  if (!selectedModel) {
    showChatNotice('现在还没有可以使用的模型。请先点“再连接一次”，等模型准备好后再发送。');
    return;
  }

  const subject = currentSubject;
  const request = {
    id: ++requestNumber,
    subject,
    version: conversationVersion,
    question: text,
    model: selectedModel,
    history: conversationHistory.slice(-12).map(item => ({ role: item.role, text: item.text.slice(0, 500) })),
    controller: new AbortController(),
    silent: false
  };
  if (!retry) {
    addMessage(text, 'user');
    $('#messageInput').value = '';
  } else if (lastFailed?.bubble?.isConnected) {
    lastFailed.bubble.closest('.message')?.remove();
  }
  lastFailed = null;
  $('#notice').hidden = true;
  request.bubble = addMessage('正在想一想…').bubble;
  request.bubble.classList.add('thinking');
  activeRequest = request;
  setRequestControls(request);

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ text, subject, model: request.model, history: request.history }),
      signal: request.controller.signal
    });
    if (!response.ok) {
      let code = 'upstream';
      try {
        code = (await response.json())?.code ?? code;
      } catch {
        // Keep the friendly generic message when the server has no readable detail.
      }
      const error = new Error('chat unavailable');
      error.code = code;
      throw error;
    }
    const answer = await readChatStream(response, request);
    if (request !== activeRequest || request.version !== conversationVersion) return;
    conversationHistory.push({ role: 'user', text }, { role: 'assistant', text: answer });
    request.bubble.classList.remove('thinking');
    $('#notice').hidden = true;
  } catch (error) {
    if (request !== activeRequest || request.version !== conversationVersion || request.silent) return;
    request.bubble.classList.remove('thinking');
    const code = error?.code;
    const messages = {
      quota: '免费模型的使用额度暂时用完了。你的问题还在，可以稍后再试，或换一个可用模型。',
      upstream: '学伴暂时没有拿到回答。你的问题还在，可以稍后再试一次；如果还不行，请重新连接。',
      stopped: '回答先停在这里啦。你的问题还在，可以点“再试一次”让学伴重新回答。',
      invalid: '当前选择的模型暂时不能使用。请换一个可用模型后再试，你的问题还在。'
    };
    const message = request.controller.signal.aborted || code === 'stopped'
      ? messages.stopped
      : messages[code] ?? '刚刚没有连上，别担心，你的问题还在。可以检查一下网络，再点“再试一次”；如果还是不行，可以稍等一会儿再来。';
    lastFailed = { question: text, bubble: request.bubble };
    showChatNotice(message, text);
  } finally {
    if (request === activeRequest) {
      activeRequest = null;
      setRequestControls(null);
    }
  }
}

$('#chatForm').addEventListener('submit', event => {
  event.preventDefault();
  send($('#messageInput').value);
});
$('#messageInput').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('#chatForm').requestSubmit();
  }
});
$('#homeBtn').addEventListener('click', goHome);
$('#backBtn').addEventListener('click', goHome);
$('.brand').addEventListener('click', goHome);
$('#resetBtn').addEventListener('click', resetConversation);
$('#stopBtn').addEventListener('click', () => stopRequest(false));
$('#modelButton').addEventListener('click', () => {
  if ($('#modelButton').disabled) return;
  const menu = $('#modelMenu');
  menu.hidden = !menu.hidden;
  $('#modelButton').setAttribute('aria-expanded', String(!menu.hidden));
});
document.addEventListener('click', event => {
  if (!event.target.closest('.model-picker')) {
    $('#modelMenu').hidden = true;
    $('#modelButton').setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    $('#modelMenu').hidden = true;
    $('#modelButton').setAttribute('aria-expanded', 'false');
  }
});
document.querySelectorAll('.future').forEach(button => button.addEventListener('click', () => {
  showChatNotice(`${button.dataset.feature}功能还在准备中，现在可以先用文字和学伴交流哦。`);
}));

loadModels();
