const state = {
  me: null,
  token: null,
  contacts: [],
  currentCallTarget: null,
  localStream: null,
  peer: null,
  events: null
};

const els = {
  displayName: document.querySelector('#displayName'),
  email: document.querySelector('#email'),
  phone: document.querySelector('#phone'),
  connectBtn: document.querySelector('#connectBtn'),
  disconnectBtn: document.querySelector('#disconnectBtn'),
  status: document.querySelector('#status'),
  presence: document.querySelector('#presence'),
  contactName: document.querySelector('#contactName'),
  contactTarget: document.querySelector('#contactTarget'),
  addContactBtn: document.querySelector('#addContactBtn'),
  contactsList: document.querySelector('#contactsList'),
  messageTarget: document.querySelector('#messageTarget'),
  messageText: document.querySelector('#messageText'),
  sendMessageBtn: document.querySelector('#sendMessageBtn'),
  messageLogs: document.querySelector('#messageLogs'),
  callTarget: document.querySelector('#callTarget'),
  startCallBtn: document.querySelector('#startCallBtn'),
  endCallBtn: document.querySelector('#endCallBtn'),
  callStatus: document.querySelector('#callStatus'),
  localVideo: document.querySelector('#localVideo'),
  remoteVideo: document.querySelector('#remoteVideo')
};

const contactsKey = 'dimbim-contacts';
const tokenKey = 'dimbim-token';

const appendLog = (text) => {
  const p = document.createElement('p');
  p.className = 'small';
  p.textContent = text;
  els.messageLogs.prepend(p);
};

const api = async (path, payload) => {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Erreur API');
  return data;
};

const saveContacts = () => localStorage.setItem(contactsKey, JSON.stringify(state.contacts));
const loadContacts = () => {
  try {
    state.contacts = JSON.parse(localStorage.getItem(contactsKey) || '[]');
  } catch {
    state.contacts = [];
  }
};

const renderContacts = () => {
  els.contactsList.innerHTML = '';
  state.contacts.forEach((contact, index) => {
    const li = document.createElement('li');
    li.innerHTML = `<strong>${contact.name}</strong><br><span class="small">${contact.target}</span>`;
    li.addEventListener('click', () => {
      els.messageTarget.value = contact.target;
      els.callTarget.value = contact.target;
    });

    const removeBtn = document.createElement('button');
    removeBtn.textContent = 'Supprimer';
    removeBtn.className = 'secondary';
    removeBtn.onclick = (event) => {
      event.stopPropagation();
      state.contacts.splice(index, 1);
      saveContacts();
      renderContacts();
    };
    li.appendChild(removeBtn);
    els.contactsList.appendChild(li);
  });
};

const connectEvents = () => {
  if (!state.token) return;
  if (state.events) state.events.close();

  const events = new EventSource(`/api/events?token=${encodeURIComponent(state.token)}`);
  state.events = events;

  events.addEventListener('register-success', (event) => {
    const data = JSON.parse(event.data);
    state.me = data.me;
    els.status.textContent = `Connecté: ${data.me.displayName} (${data.me.email || data.me.phone})`;
    els.presence.textContent = `Utilisateurs connectés: ${data.connectedUsers}`;
    appendLog('Connexion réussie ✅');
  });

  events.addEventListener('presence-update', (event) => {
    const data = JSON.parse(event.data);
    els.presence.textContent = `Utilisateurs connectés: ${data.connectedUsers}`;
  });

  events.addEventListener('new-message', (event) => {
    const data = JSON.parse(event.data);
    appendLog(`[${new Date(data.createdAt).toLocaleTimeString()}] ${data.from.displayName}: ${data.text}`);
  });

  events.addEventListener('incoming-call', async (event) => {
    const data = JSON.parse(event.data);
    const accept = window.confirm(`Appel entrant de ${data.from.displayName}. Accepter ?`);
    if (!accept) return;
    await ensureMedia();
    createPeerConnection(data.from.email || data.from.phone);
    await state.peer.setRemoteDescription(new RTCSessionDescription(data.offer));
    const answer = await state.peer.createAnswer();
    await state.peer.setLocalDescription(answer);
    await api('/api/call/answer', { token: state.token, target: data.from.email || data.from.phone, answer });
    els.callStatus.textContent = `En appel avec ${data.from.displayName}`;
  });

  events.addEventListener('call-answered', async (event) => {
    const data = JSON.parse(event.data);
    if (!state.peer) return;
    await state.peer.setRemoteDescription(new RTCSessionDescription(data.answer));
    els.callStatus.textContent = `En appel avec ${data.from.displayName}`;
  });

  events.addEventListener('ice-candidate', async (event) => {
    const data = JSON.parse(event.data);
    if (!state.peer) return;
    await state.peer.addIceCandidate(new RTCIceCandidate(data.candidate));
  });

  events.addEventListener('call-ended', () => closeCall());
};

const ensureMedia = async () => {
  if (state.localStream) return;
  state.localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  els.localVideo.srcObject = state.localStream;
};

const createPeerConnection = (target) => {
  state.currentCallTarget = target;
  state.peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });

  state.peer.ontrack = (event) => {
    els.remoteVideo.srcObject = event.streams[0];
  };

  state.peer.onicecandidate = async (event) => {
    if (!event.candidate || !state.currentCallTarget) return;
    await api('/api/call/ice', { token: state.token, target: state.currentCallTarget, candidate: event.candidate });
  };

  state.localStream.getTracks().forEach((track) => state.peer.addTrack(track, state.localStream));
};

const closeCall = () => {
  if (state.peer) state.peer.close();
  state.peer = null;
  state.currentCallTarget = null;
  els.remoteVideo.srcObject = null;
  els.callStatus.textContent = 'Aucun appel en cours';
};

els.connectBtn.onclick = async () => {
  try {
    const data = await api('/api/register', {
      displayName: els.displayName.value,
      email: els.email.value,
      phone: els.phone.value
    });
    state.me = data.me;
    state.token = data.me.token;
    localStorage.setItem(tokenKey, state.token);
    connectEvents();
  } catch (error) {
    appendLog(`❌ ${error.message}`);
  }
};

els.disconnectBtn.onclick = async () => {
  if (!state.token) return;
  await api('/api/logout', { token: state.token });
  if (state.events) state.events.close();
  state.events = null;
  state.me = null;
  state.token = null;
  localStorage.removeItem(tokenKey);
  els.status.textContent = 'Non connecté';
};

els.addContactBtn.onclick = () => {
  const name = els.contactName.value.trim();
  const target = els.contactTarget.value.trim();
  if (!name || !target) return;
  state.contacts.push({ name, target });
  saveContacts();
  renderContacts();
  els.contactName.value = '';
  els.contactTarget.value = '';
};

els.sendMessageBtn.onclick = async () => {
  if (!state.token) return appendLog('❌ Connecte-toi d’abord');
  const target = els.messageTarget.value.trim();
  const text = els.messageText.value.trim();
  if (!target || !text) return;
  try {
    const out = await api('/api/message', { token: state.token, target, text });
    appendLog(`➡️ To ${out.target}: ${out.text}`);
    els.messageText.value = '';
  } catch (error) {
    appendLog(`❌ ${error.message}`);
  }
};

els.startCallBtn.onclick = async () => {
  try {
    if (!state.token) throw new Error('Connecte-toi d’abord');
    const target = els.callTarget.value.trim();
    if (!target) throw new Error('Cible manquante');
    await ensureMedia();
    createPeerConnection(target);
    const offer = await state.peer.createOffer();
    await state.peer.setLocalDescription(offer);
    await api('/api/call/start', { token: state.token, target, offer });
    els.callStatus.textContent = `Appel en cours vers ${target}...`;
  } catch (error) {
    els.callStatus.textContent = `Erreur appel: ${error.message}`;
  }
};

els.endCallBtn.onclick = async () => {
  if (state.token && state.currentCallTarget) {
    await api('/api/call/end', { token: state.token, target: state.currentCallTarget });
  }
  closeCall();
};

loadContacts();
renderContacts();

const savedToken = localStorage.getItem(tokenKey);
if (savedToken) {
  state.token = savedToken;
  connectEvents();
}
