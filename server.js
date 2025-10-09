const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
  },
});

// In-memory state (for prototype only)
const rooms = new Map(); // roomId -> { hostId, participants: Set, queue: Array }

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

io.on('connection', (socket) => {
  socket.data.role = 'guest';

  socket.on('create-room', ({ roomId }) => {
    if (!roomId) return;
    if (rooms.has(roomId)) {
      socket.emit('error-message', 'Room already exists');
      return;
    }
    rooms.set(roomId, { hostId: socket.id, participants: new Set(), queue: [] });
    socket.join(roomId);
    socket.data.role = 'host';
    socket.data.roomId = roomId;
    io.to(socket.id).emit('room-created', { roomId });
    io.to(roomId).emit('room-state', serializeRoom(roomId));
  });

  socket.on('join-room', ({ roomId, as }) => {
    if (!roomId) return;
    if (!rooms.has(roomId)) {
      socket.emit('error-message', 'Room not found');
      return;
    }
    const room = rooms.get(roomId);
    socket.join(roomId);
    socket.data.roomId = roomId;
    socket.data.role = as === 'host' ? 'host' : 'buyer';

    if (socket.data.role === 'buyer') {
      // Enter queue first; host can invite to stage later
      if (!room.queue.includes(socket.id)) room.queue.push(socket.id);
      io.to(roomId).emit('room-state', serializeRoom(roomId));
      io.to(socket.id).emit('queued');
    } else {
      room.hostId = socket.id;
      io.to(roomId).emit('room-state', serializeRoom(roomId));
    }
  });

  socket.on('invite-next', () => {
    const roomId = socket.data.roomId;
    if (!roomId || !rooms.has(roomId)) return;
    const room = rooms.get(roomId);
    if (socket.id !== room.hostId) return;
    const nextId = room.queue.shift();
    if (!nextId) return;
    room.participants.add(nextId);
    io.to(nextId).emit('invited');
    io.to(roomId).emit('room-state', serializeRoom(roomId));
  });

  // Simple text chat
  socket.on('chat', (message) => {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    io.to(roomId).emit('chat', { from: socket.id, message, role: socket.data.role });
  });

  // Basic WebRTC signaling
  socket.on('webrtc-offer', ({ to, description }) => {
    io.to(to).emit('webrtc-offer', { from: socket.id, description });
  });
  socket.on('webrtc-answer', ({ to, description }) => {
    io.to(to).emit('webrtc-answer', { from: socket.id, description });
  });
  socket.on('webrtc-ice', ({ to, candidate }) => {
    io.to(to).emit('webrtc-ice', { from: socket.id, candidate });
  });

  // Cart actions (prototype: room-local, in-memory on socket)
  socket.data.cart = [];
  socket.on('cart:add', (item) => {
    socket.data.cart.push(item);
    socket.emit('cart:state', socket.data.cart);
  });
  socket.on('cart:remove', (sku) => {
    socket.data.cart = socket.data.cart.filter((i) => i.sku !== sku);
    socket.emit('cart:state', socket.data.cart);
  });

  socket.on('disconnect', () => {
    const roomId = socket.data.roomId;
    if (!roomId || !rooms.has(roomId)) return;
    const room = rooms.get(roomId);
    room.participants.delete(socket.id);
    room.queue = room.queue.filter((id) => id !== socket.id);
    if (socket.id === room.hostId) {
      // End room when host leaves
      io.to(roomId).emit('room-ended');
      rooms.delete(roomId);
    } else {
      io.to(roomId).emit('room-state', serializeRoom(roomId));
    }
  });
});

function serializeRoom(roomId) {
  const r = rooms.get(roomId);
  if (!r) return null;
  return {
    roomId,
    hostId: r.hostId,
    participants: Array.from(r.participants),
    queue: r.queue,
  };
}

const desiredPort = parseInt(process.env.PORT || '3000', 10);

server.on('error', (error) => {
  if (error && error.code === 'EADDRINUSE') {
    // Fallback to an ephemeral port if default is busy
    server.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'string' ? addr : addr.port;
      console.log(`Port in use. Fallback listening on http://localhost:${port}`);
    });
  } else {
    console.error('Server failed to start:', error);
    process.exit(1);
  }
});

server.listen(desiredPort, () => {
  const addr = server.address();
  const port = typeof addr === 'string' ? addr : addr.port;
  console.log(`Server listening on http://localhost:${port}`);
});
