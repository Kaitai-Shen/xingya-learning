/* The provider boundary keeps the prototype separate from a future AI service. */
const subjects = {
  math: { name: '数学', icon: '∑', color: '#dfefe2', ink: '#579269', description: '解开数字里的小秘密', subtitle: '一道一道来，找到属于你的解题思路。', prompts: ['分数的加减法怎么做？', '应用题读不懂怎么办？', '帮我理解什么是面积'] },
  chinese: { name: '语文', icon: '文', color: '#faead5', ink: '#d69a55', description: '在文字里发现大世界', subtitle: '读故事、学表达，让想法慢慢发芽。', prompts: ['怎么写好一篇作文？', '帮我理解一个成语', '阅读题应该怎么思考？'] },
  english: { name: '英语', icon: 'Aa', color: '#e4eafa', ink: '#7b93c6', description: '勇敢开口，认识新朋友', subtitle: '从一个单词开始，轻松探索英语世界。', prompts: ['怎么记住新单词？', '教我用英语介绍自己', 'a 和 an 有什么区别？'] }
};
const $ = (selector) => document.querySelector(selector);
const nav = $('#subjectNav');
const cards = $('#cards');
let currentSubject = null;
let busy = false;
let lastFailed = null;
let conversationVersion = 0;

// These methods define extension points; image and audio are intentionally not implemented.
class DemoTutorProvider {
  async sendText({ text, subject }) {
    await new Promise(resolve => setTimeout(resolve, 450));
    return `这是一个演示回复，还不是 AI 的解答。\n\n你刚才问的是“${text}”。等真正的${subjects[subject].name}学伴准备好后，我们就能一起一步步探索啦！`;
  }
  async sendImage() { throw new Error('not implemented'); }
  async sendAudio() { throw new Error('not implemented'); }
}
const tutor = new DemoTutorProvider();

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

function goHome() {
  conversationVersion++;
  currentSubject = null;
  $('#homeView').hidden = false;
  $('#chatView').hidden = true;
  $('#crumb').textContent = '学习首页';
  $('#homeBtn').classList.add('active');
  document.querySelectorAll('.subject-link').forEach(item => item.classList.remove('selected'));
}
function openSubject(key) {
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
  resetChat();
  window.scrollTo(0, 0);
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
}
function resetChat() {
  conversationVersion++;
  $('#messages').replaceChildren();
  $('#notice').hidden = true;
  $('#messageInput').value = '';
  lastFailed = null;
  addMessage(`你好呀！我是星芽学伴。✦\n\n这里是${subjects[currentSubject].name}学习空间。你可以点下面的问题试试看，也可以写下自己的问题。`);
  const suggestions = $('#suggestions');
  suggestions.replaceChildren();
  subjects[currentSubject].prompts.forEach(text => {
    const button = document.createElement('button');
    button.textContent = text + ' ↗';
    button.addEventListener('click', () => { $('#messageInput').value = text; $('#messageInput').focus(); });
    suggestions.append(button);
  });
}
async function send(text, retry = false) {
  if (!text || busy || !currentSubject) return;
  const subject = currentSubject;
  const version = conversationVersion;
  busy = true;
  $('#chatForm .send').disabled = true;
  $('#notice').hidden = true;
  if (!retry) { addMessage(text, 'user'); $('#messageInput').value = ''; }
  try {
    const reply = await tutor.sendText({ text, subject });
    if (currentSubject === subject && conversationVersion === version) {
      addMessage(reply);
      lastFailed = null;
    }
  } catch {
    if (currentSubject === subject && conversationVersion === version) {
      lastFailed = { text, subject };
      const notice = $('#notice');
      notice.replaceChildren();
      const message = document.createElement('span');
      message.textContent = '刚刚没有连上，别担心，你的问题还在。可以先检查网络，再点“再试一次”；如果还是不行，可以稍等一会儿再来。';
      const retryButton = document.createElement('button');
      retryButton.type = 'button';
      retryButton.textContent = '再试一次';
      retryButton.addEventListener('click', () => { if (lastFailed && currentSubject === lastFailed.subject) send(lastFailed.text, true); });
      notice.append(message, retryButton);
      notice.hidden = false;
    }
  } finally {
    busy = false;
    $('#chatForm .send').disabled = false;
  }
}
$('#chatForm').addEventListener('submit', event => { event.preventDefault(); send($('#messageInput').value.trim()); });
$('#messageInput').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('#chatForm').requestSubmit(); } });
$('#homeBtn').addEventListener('click', goHome);
$('#backBtn').addEventListener('click', goHome);
$('.brand').addEventListener('click', goHome);
$('#resetBtn').addEventListener('click', resetChat);
document.querySelectorAll('.future').forEach(button => button.addEventListener('click', () => {
  const notice = $('#notice');
  notice.textContent = `${button.dataset.feature}功能还在准备中，现在可以先用文字和学伴交流哦。`;
  notice.hidden = false;
}));
