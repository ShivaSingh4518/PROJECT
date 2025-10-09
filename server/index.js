import express from 'express';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, {
  cors: { origin: '*' }
});

// In-memory store for prototype
const rooms = new Map(); // roomId -> { sellerSocketId, queue: [], buyers: Map(socketId -> {name}), products: [] }

function createRoom(sellerSocketId, sellerName) {
  const roomId = uuidv4();
  rooms.set(roomId, {
    sellerSocketId,
    sellerName,
    queue: [],
    buyers: new Map(),
    products: [
      { id: 'p1', name: 'Wireless Earbuds', price: 59.99, image: '/assets/earbuds.svg', stock: 12 },
      { id: 'p2', name: 'Smartwatch', price: 129.99, image: '/assets/watch.svg', stock: 7 },
      { id: 'p3', name: 'Portable Speaker', price: 89.0, image: '/assets/speaker.svg', stock: 9 }
    ]
  });
  return roomId;
}

app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/rooms/:roomId', (req, res) => {
  const room = rooms.get(req.params.roomId);
  if (!room) return res.status(404).json({ error: 'Room not found' });
  res.json({
    roomId: req.params.roomId,
    sellerName: room.sellerName,
    queueSize: room.queue.length,
    products: room.products
  });
});

io.on('connection', (socket) => {
  socket.on('seller:create-room', ({ sellerName }, ack) => {
    const roomId = createRoom(socket.id, sellerName ?? 'Seller');
    socket.join(roomId);
    if (typeof ack === 'function') ack({ roomId });
    io.to(roomId).emit('room:state', { queueSize: rooms.get(roomId).queue.length });
  });

  socket.on('buyer:join-room', ({ roomId, name }, ack) => {
    const room = rooms.get(roomId);
    if (!room) return ack?.({ error: 'Room not found' });
    room.buyers.set(socket.id, { name: name || 'Guest', cart: [] });
    socket.join(roomId);
    // enqueue buyer
    room.queue.push(socket.id);
    ack?.({ ok: true, position: room.queue.length });
    io.to(roomId).emit('room:state', { queueSize: room.queue.length });
  });

  socket.on('seller:next', ({ roomId }) => {
    const room = rooms.get(roomId);
    if (!room || room.sellerSocketId !== socket.id) return;
    const nextBuyerSocketId = room.queue.shift();
    if (!nextBuyerSocketId) return;
    io.to(nextBuyerSocketId).emit('invited', { roomId, sellerSocketId: room.sellerSocketId });
    io.to(roomId).emit('room:state', { queueSize: room.queue.length });
  });

  // WebRTC signaling passthrough
  socket.on('signal', ({ to, data }) => {
    if (typeof to === 'string' && to.startsWith('room:')) {
      const roomId = to.slice(5);
      const room = rooms.get(roomId);
      if (!room) return;
      // If seller is needed, respond with seller socket id
      if (data?.needSeller) {
        io.to(socket.id).emit('signal', { from: room.sellerSocketId, data: { iAmSeller: true } });
        return;
      }
    }
    io.to(to).emit('signal', { from: socket.id, data });
  });

  // Chat
  socket.on('chat:message', ({ roomId, message, name }) => {
    io.to(roomId).emit('chat:message', { id: uuidv4(), name, message, at: Date.now() });
  });

  // Cart actions
  socket.on('cart:add', ({ roomId, productId }, ack) => {
    const room = rooms.get(roomId);
    if (!room) return ack?.({ error: 'Room not found' });
    const product = room.products.find(p => p.id === productId);
    if (!product || product.stock <= 0) return ack?.({ error: 'Out of stock' });
    const buyer = room.buyers.get(socket.id);
    if (!buyer) return ack?.({ error: 'Buyer not found' });
    buyer.cart.push({ productId, price: product.price });
    product.stock -= 1;
    io.to(roomId).emit('products:update', room.products);
    ack?.({ ok: true, cart: buyer.cart });
  });

  socket.on('disconnect', () => {
    // cleanup: remove from any queues and buyers maps
    for (const [roomId, room] of rooms.entries()) {
      if (room.sellerSocketId === socket.id) {
        rooms.delete(roomId);
        io.to(roomId).emit('room:closed');
        continue;
      }
      const idx = room.queue.indexOf(socket.id);
      if (idx !== -1) room.queue.splice(idx, 1);
      if (room.buyers.has(socket.id)) room.buyers.delete(socket.id);
      io.to(roomId).emit('room:state', { queueSize: room.queue.length });
    }
  });
});

const desiredPort = process.env.PORT ? Number(process.env.PORT) : 3000;
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    // Fallback to ephemeral port
    server.listen(0);
  } else {
    throw err;
  }
});
server.listen(desiredPort, () => {
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : desiredPort;
  // eslint-disable-next-line no-console
  console.log(`Server listening on http://localhost:${actualPort}`);
});
