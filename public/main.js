// Socket.IO client is loaded globally via script tag
const socket = io();
let currentRoomId = null;
let localStream = null;
let peer = null;
let isSeller = false;
let currentRemoteSocketId = null;

const $ = (id) => document.getElementById(id);

// UI Elements
const sellerName = $('sellerName');
const createRoomBtn = $('createRoom');
const roomIdEl = $('roomId');
const inviteNextBtn = $('inviteNext');

const buyerName = $('buyerName');
const joinRoomId = $('joinRoomId');
const joinRoomBtn = $('joinRoom');
const inviteStatus = $('inviteStatus');

const productsEl = $('products');
const cartEl = $('cart');
const checkoutBtn = $('checkout');

const localVideo = $('localVideo');
const remoteVideo = $('remoteVideo');

const chatInput = $('chatInput');
const sendChatBtn = $('sendChat');
const messages = $('messages');

function appendMessage(name, text) {
  const div = document.createElement('div');
  div.className = 'message';
  div.textContent = `${name}: ${text}`;
  messages.appendChild(div);
  messages.scrollTop = messages.scrollHeight;
}

createRoomBtn.onclick = async () => {
  socket.emit('seller:create-room', { sellerName: sellerName.value || 'Seller' }, ({ roomId }) => {
    currentRoomId = roomId;
    roomIdEl.textContent = roomId;
    inviteNextBtn.disabled = false;
    joinRoomId.value = roomId;
    isSeller = true;
    loadProducts();
  });
};

inviteNextBtn.onclick = () => {
  if (!currentRoomId) return;
  socket.emit('seller:next', { roomId: currentRoomId });
};

joinRoomBtn.onclick = () => {
  const name = buyerName.value || 'Guest';
  const rid = joinRoomId.value.trim();
  if (!rid) return alert('Enter Room ID');
  currentRoomId = rid;
  socket.emit('buyer:join-room', { roomId: rid, name }, (resp) => {
    if (resp?.error) return alert(resp.error);
    inviteStatus.textContent = `In queue. Your position: ${resp.position}`;
    loadProducts();
  });
};

sendChatBtn.onclick = () => {
  const text = chatInput.value.trim();
  if (!text || !currentRoomId) return;
  socket.emit('chat:message', { roomId: currentRoomId, name: buyerName.value || sellerName.value || 'User', message: text });
  chatInput.value = '';
};

socket.on('chat:message', (msg) => {
  appendMessage(msg.name, msg.message);
});

socket.on('room:state', ({ queueSize }) => {
  const el = document.getElementById('queueSize');
  if (el) el.textContent = String(queueSize);
});

socket.on('products:update', (products) => renderProducts(products));

socket.on('invited', async ({ sellerSocketId }) => {
  inviteStatus.textContent = 'Invited to live session! Starting call…';
  await startCall(sellerSocketId);
});

async function loadProducts() {
  if (!currentRoomId) return;
  const res = await fetch(`/api/rooms/${currentRoomId}`);
  if (!res.ok) return;
  const data = await res.json();
  renderProducts(data.products || []);
}

function renderProducts(products) {
  productsEl.innerHTML = '';
  products.forEach((p) => {
    const li = document.createElement('li');
    const left = document.createElement('div');
    left.style.display = 'flex';
    left.style.alignItems = 'center';
    left.style.gap = '8px';

    const img = document.createElement('img');
    img.src = p.image;
    img.alt = p.name;
    img.width = 40;
    img.height = 40;

    const name = document.createElement('div');
    name.textContent = `${p.name} — $${p.price.toFixed(2)} (${p.stock} left)`;

    left.appendChild(img);
    left.appendChild(name);

    const btn = document.createElement('button');
    btn.textContent = 'Add to Cart';
    btn.disabled = p.stock <= 0 || !currentRoomId;
    btn.onclick = () => addToCart(p.id);

    li.appendChild(left);
    li.appendChild(btn);

    productsEl.appendChild(li);
  });
}

function renderCart(items) {
  cartEl.innerHTML = '';
  let total = 0;
  items.forEach((i) => { total += i.price; });
  items.forEach((i, idx) => {
    const li = document.createElement('li');
    li.textContent = `Item ${idx + 1} — $${i.price.toFixed(2)}`;
    cartEl.appendChild(li);
  });
  checkoutBtn.disabled = items.length === 0;
  if (items.length > 0) {
    const li = document.createElement('li');
    li.innerHTML = `<strong>Total</strong>: $${total.toFixed(2)}`;
    cartEl.appendChild(li);
  }
}

function addToCart(productId) {
  if (!currentRoomId) return;
  socket.emit('cart:add', { roomId: currentRoomId, productId }, (resp) => {
    if (resp?.error) return alert(resp.error);
    renderCart(resp.cart);
  });
}

checkoutBtn.onclick = () => {
  alert('Checkout flow would go here (Stripe).');
};

async function startCall(remoteSocketId) {
  currentRemoteSocketId = remoteSocketId;
  localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  localVideo.srcObject = localStream;

  ensurePeer();
  localStream.getTracks().forEach((t) => peer.addTrack(t, localStream));

  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);
  socket.emit('signal', { to: currentRemoteSocketId, data: { sdp: peer.localDescription } });
}

function ensurePeer() {
  if (peer) return peer;
  peer = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
  });
  peer.ontrack = (ev) => {
    remoteVideo.srcObject = ev.streams[0];
  };
  peer.onicecandidate = (ev) => {
    if (ev.candidate && currentRemoteSocketId) {
      socket.emit('signal', { to: currentRemoteSocketId, data: { ice: ev.candidate } });
    }
  };
  return peer;
}

async function ensureLocalMedia() {
  if (!localStream) {
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    localVideo.srcObject = localStream;
  }
  return localStream;
}

// Global signaling handler supports both buyer and seller roles
socket.on('signal', async ({ from, data }) => {
  // If we are seller and receive an offer, set up and answer
  if (data?.sdp && data.sdp.type === 'offer') {
    currentRemoteSocketId = from;
    await ensureLocalMedia();
    ensurePeer();
    localStream.getTracks().forEach((t) => peer.addTrack(t, localStream));
    await peer.setRemoteDescription(new RTCSessionDescription(data.sdp));
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    socket.emit('signal', { to: from, data: { sdp: peer.localDescription } });
  } else if (data?.sdp && data.sdp.type === 'answer') {
    // Buyer receives answer
    ensurePeer();
    await peer.setRemoteDescription(new RTCSessionDescription(data.sdp));
  } else if (data?.ice) {
    try {
      ensurePeer();
      await peer.addIceCandidate(data.ice);
    } catch {}
  }
});
