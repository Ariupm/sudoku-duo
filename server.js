const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// 数独生成器（同之前）
function generateSudoku(difficulty = 'medium') {
  const board = Array(9).fill(null).map(() => Array(9).fill(0));
  
  for (let i = 0; i < 9; i += 3) {
    fillBox(board, i, i);
  }
  
  solveSudoku(board);
  const solution = board.map(row => [...row]);
  
  const removeCount = { 'easy': 30, 'medium': 40, 'hard': 50 };
  const puzzle = board.map(row => [...row]);
  let removed = 0;
  const target = removeCount[difficulty] || 40;
  
  while (removed < target) {
    const row = Math.floor(Math.random() * 9);
    const col = Math.floor(Math.random() * 9);
    if (puzzle[row][col] !== 0) {
      puzzle[row][col] = 0;
      removed++;
    }
  }
  
  return { puzzle, solution };
}

function fillBox(board, startRow, startCol) {
  const nums = [1,2,3,4,5,6,7,8,9];
  shuffle(nums);
  let idx = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      board[startRow + i][startCol + j] = nums[idx++];
    }
  }
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function isValid(board, row, col, num) {
  for (let x = 0; x < 9; x++) {
    if (board[row][x] === num) return false;
  }
  for (let x = 0; x < 9; x++) {
    if (board[x][col] === num) return false;
  }
  const startRow = row - row % 3;
  const startCol = col - col % 3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (board[startRow + i][startCol + j] === num) return false;
    }
  }
  return true;
}

function solveSudoku(board) {
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      if (board[row][col] === 0) {
        for (let num = 1; num <= 9; num++) {
          if (isValid(board, row, col, num)) {
            board[row][col] = num;
            if (solveSudoku(board)) return true;
            board[row][col] = 0;
          }
        }
        return false;
      }
    }
  }
  return true;
}

// 游戏房间
const rooms = new Map();
const playerRooms = new Map();

class SudokuRoom {
  constructor(id, difficulty) {
    this.id = id;
    this.difficulty = difficulty;
    this.players = [];
    this.puzzle = null;
    this.solution = null;
    this.board = null;
    this.started = false;
    this.startTime = null;
    this.completed = false;
  }

  init() {
    const game = generateSudoku(this.difficulty);
    this.puzzle = game.puzzle;
    this.solution = game.solution;
    this.board = game.puzzle.map(row => [...row]);
  }

  addPlayer(ws, name, id) {
    if (this.players.length < 2) {
      this.players.push({ ws, name, id, filled: 0 });
      return true;
    }
    return false;
  }

  start() {
    if (this.players.length === 2) {
      this.init();
      this.started = true;
      this.startTime = Date.now();
      this.broadcast({
        type: 'start',
        puzzle: this.puzzle,
        players: this.players.map(p => ({ id: p.id, name: p.name, color: this.players.indexOf(p) === 0 ? 'blue' : 'green' }))
      });
    }
  }

  placeNumber(playerId, row, col, num) {
    if (this.completed) return;
    
    // 验证是否可以放置
    if (this.puzzle[row][col] !== 0) return; // 不能修改原题
    
    this.board[row][col] = num;
    
    // 记录谁填的
    const playerIndex = this.players.findIndex(p => p.id === playerId);
    if (num !== 0 && this.board[row][col] === this.solution[row][col]) {
      this.players[playerIndex].filled++;
    }
    
    // 检查是否完成
    const complete = this.checkComplete();
    
    this.broadcast({
      type: 'update',
      board: this.board,
      lastMove: { playerId, row, col, num },
      players: this.players.map(p => ({ id: p.id, name: p.name, filled: p.filled })),
      complete
    });
    
    if (complete) {
      this.completed = true;
      const duration = Math.floor((Date.now() - this.startTime) / 1000);
      this.broadcast({
        type: 'complete',
        duration,
        players: this.players.map(p => ({ id: p.id, name: p.name, filled: p.filled }))
      });
    }
  }

  checkComplete() {
    for (let i = 0; i < 9; i++) {
      for (let j = 0; j < 9; j++) {
        if (this.board[i][j] !== this.solution[i][j]) return false;
      }
    }
    return true;
  }

  broadcast(data) {
    const msg = JSON.stringify(data);
    this.players.forEach(p => {
      if (p.ws.readyState === WebSocket.OPEN) {
        p.ws.send(msg);
      }
    });
  }
}

// WebSocket 处理
wss.on('connection', (ws) => {
  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      
      switch (data.type) {
        case 'join':
          handleJoin(ws, data);
          break;
        case 'place':
          handlePlace(ws, data);
          break;
        case 'restart':
          handleRestart(ws, data);
          break;
      }
    } catch (e) {
      console.error('Error:', e);
    }
  });

  ws.on('close', () => {
    handleDisconnect(ws);
  });
});

function handleJoin(ws, data) {
  const { roomId, playerName, playerId, difficulty } = data;
  
  let room = rooms.get(roomId);
  if (!room) {
    room = new SudokuRoom(roomId, difficulty || 'medium');
    rooms.set(roomId, room);
  }
  
  if (room.addPlayer(ws, playerName, playerId)) {
    playerRooms.set(ws, { room, playerId });
    
    ws.send(JSON.stringify({
      type: 'joined',
      playerId,
      playerIndex: room.players.length,
      waiting: room.players.length < 2
    }));
    
    room.broadcast({
      type: 'roomUpdate',
      players: room.players.map(p => ({ id: p.id, name: p.name })),
      ready: room.players.length === 2
    });
    
    if (room.players.length === 2) {
      setTimeout(() => room.start(), 1000);
    }
  } else {
    ws.send(JSON.stringify({ type: 'error', message: '房间已满' }));
  }
}

function handlePlace(ws, data) {
  const roomInfo = playerRooms.get(ws);
  if (!roomInfo) return;
  
  const { room, playerId } = roomInfo;
  const { row, col, num } = data;
  
  room.placeNumber(playerId, row, col, num);
}

function handleRestart(ws, data) {
  const roomInfo = playerRooms.get(ws);
  if (!roomInfo) return;
  
  const { room } = roomInfo;
  const { difficulty } = data;
  
  room.difficulty = difficulty || 'medium';
  room.init();
  room.started = true;
  room.startTime = Date.now();
  room.completed = false;
  room.players.forEach(p => p.filled = 0);
  
  room.broadcast({
    type: 'start',
    puzzle: room.puzzle,
    players: room.players.map(p => ({ id: p.id, name: p.name, color: room.players.indexOf(p) === 0 ? 'blue' : 'green' }))
  });
}

function handleDisconnect(ws) {
  const roomInfo = playerRooms.get(ws);
  if (!roomInfo) return;
  
  const { room, playerId } = roomInfo;
  room.players = room.players.filter(p => p.id !== playerId);
  playerRooms.delete(ws);
  
  room.broadcast({
    type: 'playerLeft',
    playerId
  });
  
  if (room.players.length === 0) {
    rooms.delete(room.id);
  }
}

app.get('/health', (req, res) => {
  res.json({ status: 'ok', rooms: rooms.size });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🧩 Sudoku Duo running on port ${PORT}`);
});