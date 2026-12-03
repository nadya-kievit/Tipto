// Start Vite, then: node tests/playerPieces.browser.mjs [base URL] [Chrome path]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const base = process.argv[2] || 'http://127.0.0.1:5178'
const profile = await mkdtemp(join(tmpdir(), 'tipto-player-pieces-'))
const browser = spawn(process.argv[3] || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--no-sandbox', '--no-first-run', '--disable-background-networking',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
let ws, command
try {
  const endpoint = await new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(Error('Chrome startup timed out')), 15000)
    browser.on('error', reject)
    browser.stderr.on('data', chunk => {
      output += chunk
      const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) { clearTimeout(timer); resolve(match[1]) }
    })
  })
  ws = new WebSocket(endpoint)
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject) })
  let id = 0
  const jobs = new Map(), errors = []
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails)
    const job = jobs.get(message.id)
    if (!job) return
    jobs.delete(message.id)
    clearTimeout(job.timer)
    if (message.error) job.reject(Error(JSON.stringify(message.error)))
    else job.resolve(message.result)
  })
  command = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const next = ++id
    const timer = setTimeout(() => reject(Error(`CDP timeout: ${method}`)), 15000)
    jobs.set(next, { resolve, reject, timer })
    ws.send(JSON.stringify({ id: next, method, params, sessionId }))
  })
  const { targetId } = await command('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await command('Target.attachToTarget', { targetId, flatten: true })
  const page = (method, params) => command(method, params, sessionId)
  const evaluate = async expression => {
    const result = await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  await page('Page.enable')
  await page('Runtime.enable')
  await page('Page.bringToFront')
  const players = Array.from({ length: 6 }, (_, i) => ({
    id: `p${i}`, name: `Player ${i}`, settingsPlayerKey: `slot${i}`,
    color: ['Purple', 'Orange', 'Red', 'Blue', 'Green', 'Yellow'][i],
    startPosition: { row: i * 2, col: i * 2 },
    pieces: Array.from({ length: 16 }, (_, p) => ({
      name: `P${p}`,
      cells: p === 2 ? [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]]
        : p === 3 ? [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0]] : [[0, 0], [0, 1], [1, 0]],
      placed: i === 1 && p === 0,
      ability: p === 14 ? 'scout' : p === 15 ? 'connector' : null,
    })),
  }))
  const game = { gameId: 'popover-test', status: 'playing', currentPlayerId: 'p0', revision: 1,
    turnNumber: 1, moveHistory: [], players,
    settings: { boardLayout:'rooms', playerCount:6, moveTimeLimitSeconds:45, players: Object.fromEntries(players.map(p => [p.settingsPlayerKey, {}])) },
    board: Array.from({ length: 16 }, () => Array.from({ length: 19 }, () => ({ playable: true, occupied: false }))),
  }
  await page('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('tipto-player-popover-test',JSON.stringify({playerId:'p0',playerToken:'test'}));
    const game=${JSON.stringify(game)}, nativeFetch=fetch, NativeSocket=WebSocket;
    window.__gameFixture=game;
    const rematch={...structuredClone(game),gameId:'rematch-test',lobbyMode:true,status:'waiting',adminPlayerId:'p0',currentPlayerId:null,turnNumber:0,moveHistory:[]};
    window.__restartCount=0;
    window.__soundCount=0;
    window.__soundEvents=[];
    window.__musicStarts=0;
    window.__quitCount=0;
    window.__confettiFrames=new Set();
    window.__confettiDraws=0;
    window.__confettiBottomDraws=0;
    window.__confettiOpaque=true;
    const nativeFrame=requestAnimationFrame, nativeCancel=cancelAnimationFrame, nativeFill=CanvasRenderingContext2D.prototype.fillRect;
    window.requestAnimationFrame=callback=>{
      if(callback.name!=='draw') return nativeFrame(callback);
      const id=nativeFrame(time=>{window.__confettiFrames.delete(id);callback(time)});
      window.__confettiFrames.add(id);return id;
    };
    window.cancelAnimationFrame=id=>{window.__confettiFrames.delete(id);nativeCancel(id)};
    CanvasRenderingContext2D.prototype.fillRect=function(...args){
      if(this.canvas.classList.contains('winConfetti')){
        window.__confettiDraws++;
        window.__confettiOpaque=window.__confettiOpaque&&this.globalAlpha===1;
        if(this.getTransform().f>this.canvas.height-60*devicePixelRatio)window.__confettiBottomDraws++;
      }
      return nativeFill.apply(this,args);
    };
    const soundUrls=new WeakMap(), nativeArrayBuffer=Response.prototype.arrayBuffer, nativeDecode=BaseAudioContext.prototype.decodeAudioData, nativeStart=AudioBufferSourceNode.prototype.start;
    Response.prototype.arrayBuffer=function(){return nativeArrayBuffer.call(this).then(data=>{soundUrls.set(data,this.url);return data})};
    BaseAudioContext.prototype.decodeAudioData=function(data,...rest){const url=soundUrls.get(data);return nativeDecode.call(this,data,...rest).then(buffer=>{if(url)soundUrls.set(buffer,url);return buffer})};
    AudioBufferSourceNode.prototype.start=function(...args){
      if(this.loop&&soundUrls.get(this.buffer)?.endsWith('/sounds/background.mp3')) window.__musicStarts++;
      if(!this.loop&&soundUrls.has(this.buffer)){
        window.__soundCount++;
        window.__soundEvents.push({src:soundUrls.get(this.buffer),state:this.context.state,duration:this.buffer.duration,sampleRate:this.buffer.sampleRate,startAt:args[0]});
      }
      return nativeStart.apply(this,args);
    };
    window.fetch=(url,options)=>{
      if(String(url).endsWith('/quit')) window.__quitCount++;
      if(String(url).endsWith('/restart')){
        window.__restartCount++;
        return Promise.resolve(new Response(JSON.stringify(rematch),{status:200,headers:{'Content-Type':'application/json'}}));
      }
      if(String(url).includes('/games/rematch-test'))return Promise.resolve(new Response(JSON.stringify(rematch),{status:200,headers:{'Content-Type':'application/json'}}));
      return String(url).includes('/games/popover-test')?Promise.resolve(new Response(JSON.stringify(game),{status:200,headers:{'Content-Type':'application/json'}})):nativeFetch(url,options);
    };
    window.WebSocket=class {static OPEN=1;constructor(url,protocols){if(!String(url).includes('/games/popover-test/')&&!String(url).includes('/games/rematch-test/'))return new NativeSocket(url,protocols);this.readyState=1;window.__gameSocket=this;setTimeout(()=>this.onopen?.(),0)}close(){this.readyState=3}send(){}};
  ` })
  await page('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
  await page('Page.navigate', { url: `${base}/game/popover-test` })
  for (let i = 0; i < 100; i++) {
    if (await evaluate(`document.querySelectorAll('.playerStatusCard').length === 6`)) break
    await wait(100)
  }
  const geometry = () => evaluate(`(() => {
    const rect=el=>{const r=el.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height}};
    const pop=document.querySelector('.playerPiecesPopover:popover-open'),card=pop?.closest('.playerStatusCard'),r=pop?.getBoundingClientRect();
    return {cards:[...document.querySelectorAll('.playerStatusCard')].map(rect),card:card&&rect(card),pop:pop&&rect(pop),count:pop?.querySelectorAll('.pieceCard').length,
      hit:pop&&pop.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)),shape:pop&&rect(pop.querySelector('.pieceShape'))};
  })()`)
  for (const [width, height, portrait, deviceScaleFactor] of [[1920, 1080, false, 1], [900, 1200, true, 1.25]]) {
    await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })
    await wait(300)
    const boardLayout = await evaluate(`(() => {
      const stage = document.querySelector('.boardStage');
      const surface = stage.querySelector('.gameBoardSurface');
      const stageRect = stage.getBoundingClientRect();
      const board = surface.getBoundingClientRect();
      const {paddingTop, paddingBottom} = getComputedStyle(stage);
      const tile = (row, col) => surface.querySelector('.tile[data-row="'+row+'"][data-col="'+col+'"]').getBoundingClientRect();
      const first = tile(0, 0), nextCol = tile(0, 1), nextRow = tile(1, 0);
      const availableHeight = stageRect.height - parseFloat(paddingTop) - parseFloat(paddingBottom);
      return {
        square: Math.abs(first.width-first.height) < .05 && first.width > 0,
        gaps: [nextCol.left-first.right, nextRow.top-first.bottom],
        fits: board.width <= stageRect.width + 1 && board.height <= availableHeight + 1,
        fillsOneAxis: Math.min(Math.abs(board.width-stageRect.width), Math.abs(board.height-availableHeight)) < 1,
      };
    })()`)
    assert.ok(boardLayout.square && boardLayout.fits && boardLayout.fillsOneAxis, 'Square tiles fill the rectangular board slot without overflowing')
    assert.ok(boardLayout.gaps.every(gap => Math.abs(gap - 2) < .05), 'CSS keeps both tile gaps at 2px')
    const before = await geometry()
    await evaluate(`document.querySelector('.viewPiecesButton').click()`)
    await wait(100)
    const after = await geometry()
    assert.deepEqual(after.cards, before.cards, 'Opening must not move or resize player cards')
    assert.equal(after.count, 15, 'Only unplaced pieces are shown')
    assert.ok(portrait ? after.pop.top >= after.card.bottom : after.pop.left >= after.card.right, 'Popover opens on the correct side')
    assert.ok(Math.abs(portrait ? after.pop.left - after.card.left : after.pop.top - after.card.top) < 1, 'Popover aligns with its own player card')
    assert.ok(after.pop.right <= width, 'Popover fits the viewport')
    assert.ok(after.hit, 'Popover appears above the board without clipping')
    assert.equal(after.shape.width, 17, 'Both layouts use 8px cells with 1px gaps')
    assert.equal(await evaluate(`document.querySelector('.viewPiecesButton').innerText`), 'Hide')
    await evaluate(`document.querySelector('.playerPiecesPopover:popover-open .pieceCard').click()`)
    assert.ok((await geometry()).pop, 'Clicking pieces keeps the popover open')
    await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    assert.equal((await geometry()).pop, null, 'Escape closes the popover')
    assert.equal(await evaluate(`document.querySelector('.viewPiecesButton').innerText`), 'Pieces')
    await evaluate(`document.querySelector('.viewPiecesButton').click()`)
    await page('Input.dispatchMouseEvent', { type: 'mousePressed', x: width - 5, y: height - 5, button: 'left', clickCount: 1 })
    await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x: width - 5, y: height - 5, button: 'left', clickCount: 1 })
    assert.equal((await geometry()).pop, null, 'Outside clicks close the popover')
    await evaluate(`document.querySelector('.viewPiecesButton').click(); document.querySelectorAll('.viewPiecesButton')[1].click()`)
    assert.equal(await evaluate(`document.querySelectorAll('.playerPiecesPopover:popover-open').length`), 1, 'Opening another player closes the previous popover')
    const other = await geometry()
    assert.ok(Math.abs(portrait ? other.pop.left - other.card.left : other.pop.top - other.card.top) < 1, 'Each popover anchors to its own card')
    await evaluate(`document.querySelectorAll('.viewPiecesButton')[1].click()`)
    assert.equal((await geometry()).pop, null, 'The Pieces button also toggles the popover closed')

    const cursorCenter = () => evaluate(`(() => {
      const rect = document.querySelector('[data-held-piece]').getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`)
    await evaluate(`document.querySelector('.pieceCardGrid button').dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 150, clientY: 200 }))`)
    assert.deepEqual(await cursorCenter(), { x: 150, y: 200 }, 'The held piece starts centered on the selection point')
    const startCell = await evaluate(`(() => {
      const r=document.querySelector('.gameBoardGrid .tile[data-row="0"][data-col="0"]').getBoundingClientRect();
      return {x:r.left+r.width/2,y:r.top+r.height/2};
    })()`)
    await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...startCell })
    await wait(100)
    const center = await cursorCenter()
    assert.ok(Math.abs(center.x - startCell.x) < 1 && Math.abs(center.y - startCell.y) < 1, 'The held piece stays centered on the pointer')
    const heldGrid = await evaluate(`(() => {
      const held = document.querySelector('[data-held-piece]');
      const board = document.querySelector('[data-game-board]');
      const tileWidth = el => el.querySelector('.gameBoardTile').getBoundingClientRect().width;
      return {
        tileCount: held.querySelectorAll('.gameBoardTile').length,
        sameGap: getComputedStyle(held).gap === getComputedStyle(board).gap,
        sameTileSize: Math.abs(tileWidth(held) - tileWidth(board)) < 0.05,
      };
    })()`)
    assert.deepEqual(heldGrid, { tileCount: 3, sameGap: true, sameTileSize: true }, 'The held piece uses the board tile size and gap')
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.gameBoardGrid .tile[data-occupied="true"]')].map(el=>[Number(el.dataset.row),Number(el.dataset.col)])`),
      [[0, 0], [0, 1], [1, 0]], 'Pointer preview uses board row/column coordinates in both layouts')
    await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
  }
  for (const [width, height] of [[1920, 1080], [1366, 768], [900, 1200], [720, 1200]]) {
    await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    for (const pieceName of ['P2', 'P3']) {
      await evaluate(`document.querySelector('.pieceCardGrid [data-piece-name="${pieceName}"]').click()`)
      for (let turn = 0; turn < 4; turn++) {
        const fit = await evaluate(`(() => {
          const card = document.querySelector('.pieceCardGrid [data-piece-name="${pieceName}"]');
          const shape = card.querySelector('.pieceShape').getBoundingClientRect();
          const cell = card.querySelector('.pieceFinishTile').getBoundingClientRect();
          return { width: shape.width, height: shape.height, cellWidth: cell.width, cellHeight: cell.height,
            cardWidth: card.clientWidth, cardHeight: card.clientHeight };
        })()`)
        assert.ok(fit.cellWidth > 0 && fit.cellWidth <= 20 && Math.abs(fit.cellWidth - fit.cellHeight) < 0.05 &&
          fit.width <= fit.cardWidth - 12 + 0.55 && fit.height <= fit.cardHeight - 12 + 0.55,
        `Piece preview for ${pieceName} fits at ${width}x${height}: ${JSON.stringify(fit)}`)
        await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 })
        await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 })
      }
      await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
      await page('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 })
    }
  }
  const soundCount = () => evaluate('window.__soundCount')
  const expectSound = async (action, label, count = 1) => {
    const before = await soundCount()
    await action()
    await wait(100)
    assert.equal(await soundCount(), before + count, label)
  }
  const clickPiece = async (index = 0) => {
    const point = await evaluate(`(() => {
      const r = document.querySelectorAll('.pieceCardGrid button')[${index}].getBoundingClientRect();
      return {x:r.left+r.width/2,y:r.top+r.height/2};
    })()`)
    await page('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
    await page('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
  }
  const clickFirstPiece = () => clickPiece(0)
  const lastSound = () => evaluate(`new URL(window.__soundEvents.at(-1).src).pathname`)
  await expectSound(clickFirstPiece, 'Selecting plays the pickup sound')
  await expectSound(clickFirstPiece, 'Returning the selected piece plays the placement sound once')
  assert.equal(await lastSound(), '/sounds/place-piece.mp3')
  assert.equal(await evaluate(`document.querySelector('.pieceCardGrid [aria-pressed="true"]') !== null`), false)
  assert.equal(await evaluate(`document.querySelector('[data-held-piece]') !== null`), false)
  await expectSound(clickFirstPiece, 'The piece can be selected again')
  await expectSound(() => clickPiece(1), 'Switching directly to another piece plays only pickup')
  assert.equal(await lastSound(), '/sounds/pickup-piece.mp3')
  assert.equal(await evaluate(`document.querySelectorAll('.pieceCardGrid button')[1].getAttribute('aria-pressed')`), 'true')
  await expectSound(() => page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }), 'Escape returns the piece with one placement sound')
  assert.equal(await lastSound(), '/sounds/place-piece.mp3')
  await expectSound(clickFirstPiece, 'Pickup after returning a piece plays once')
  await expectSound(() => page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }), 'Rotating stays silent', 0)
  await expectSound(() => page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 }), 'Flipping stays silent', 0)
  const placedPiece = await evaluate(`document.querySelector('.pieceCardGrid [aria-pressed="true"]').dataset.pieceName`)
  const target = await evaluate(`(() => {
    const rect=document.querySelector('.gameBoardGrid .tile[data-row="0"][data-col="0"]').getBoundingClientRect();
    return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};
  })()`)
  await page('Input.dispatchMouseEvent', { type: 'mouseMoved', ...target })
  await wait(100)
  await expectSound(async () => {
    await page('Input.dispatchMouseEvent', { type: 'mousePressed', ...target, button: 'left', clickCount: 1 })
    await page('Input.dispatchMouseEvent', { type: 'mouseReleased', ...target, button: 'left', clickCount: 1 })
  }, 'Placing a piece plays immediately before server confirmation')
  await expectSound(() => evaluate(`(() => {
    const game=window.__gameFixture;
    game.revision++; game.currentPlayerId='p1';
    game.moveHistory.push({playerId:'p0',pieceName:${JSON.stringify(placedPiece)},cells:[]});
    window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game})});
  })()`), 'The server confirmation does not duplicate the local placement sound', 0)
  await expectSound(() => evaluate(`(() => {
    const game=window.__gameFixture;
    game.revision++; game.currentPlayerId='p1';
    game.moveHistory.push({playerId:'p1',pieceName:'P0',cells:[]});
    window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game})});
  })()`), 'Another player placing a piece plays once')
  await expectSound(() => evaluate(`(() => {
    const game=window.__gameFixture;
    game.revision++; game.currentPlayerId='p0';
    window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game})});
  })()`), 'Becoming the current player stays silent', 0)
  await expectSound(() => evaluate(`window.__gameSocket.onmessage({data:JSON.stringify({type:'error',reason:'Test notification'})})`), 'A visible notification plays one sound')
  const beforeRepeat = await soundCount()
  await evaluate(`window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game:window.__gameFixture})})`)
  await wait(100)
  assert.equal(await soundCount(), beforeRepeat, 'Repeated snapshots do not replay placement or turn sounds')
  const soundEvents = await evaluate('window.__soundEvents')
  assert.deepEqual(soundEvents.slice(-3).map(event => new URL(event.src).pathname), ['/sounds/place-piece.mp3', '/sounds/place-piece.mp3', '/sounds/notification.mp3'])
  assert.ok(soundEvents.every(event => event.state === 'running' && event.duration > 0.1), 'Web Audio plays the decoded effects on a running context')
  assert.equal(await evaluate('window.__musicStarts'), 1, 'Background music starts once and keeps looping')
  await evaluate(`(() => {
    const game=window.__gameFixture;
    game.revision++; game.turnEndsAt=Date.now()+4500;
    game.settings.moveTimeLimitSeconds=30;
    window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game})});
  })()`)
  const beforeCountdown = await soundCount()
  await wait(800)
  assert.equal(await soundCount(), beforeCountdown + 1, 'The countdown clip starts in the last four seconds')
  assert.equal(await evaluate('new URL(window.__soundEvents.at(-1).src).pathname'), '/sounds/timer-countdown.mp3')
  await evaluate(`(() => {
    const game=window.__gameFixture;
    game.revision++; game.turnEndsAt=Date.now()+30000;
    window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game})});
  })()`)
  await wait(300)
  assert.equal(await soundCount(), beforeCountdown + 1, 'A new turn does not replay the countdown early')
  const clickSelector = async selector => {
    const point = await evaluate(`(() => { const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()`)
    await page('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
    await page('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
    await wait(50)
  }
  await clickSelector('.pieceCardGrid button')
  await clickSelector('.headerMenuToggle')
  assert.equal(await evaluate(`document.querySelector('.headerMenuPanel').matches(':popover-open')`), true)
  assert.equal(await evaluate(`!!document.querySelector('[data-held-piece]')`), true, 'Opening Menu preserves the held piece')
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.headerMenuToggle')).backgroundImage`), 'none', 'Global button gradients do not leak into the menu')
  assert.equal(await evaluate(`(() => {
    const panel=document.querySelector('.headerMenuPanel'), r=panel.getBoundingClientRect();
    return Math.abs(r.width-330)<1 && panel.contains(document.elementFromPoint(r.left+20,r.top+20));
  })()`), true, 'The 330px menu sits above the held piece and board')
  await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  assert.equal(await evaluate(`!!document.querySelector('.headerMenuPanel')`), false)
  assert.equal(await evaluate(`!!document.querySelector('[data-held-piece]')`), true, 'Escape closes only the menu')
  await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  assert.equal(await evaluate(`!!document.querySelector('[data-held-piece]')`), false, 'Escape puts the piece back once the menu is closed')
  await clickSelector('.headerMenuToggle')
  const beforePreview = await soundCount()
  await evaluate(`(() => {
    const input=document.querySelector('#header-audio-effects');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'42');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`)
  assert.equal(await soundCount(), beforePreview, 'Dragging the slider does not preview on every input')
  assert.equal(await evaluate(`document.querySelector('output[for="header-audio-effects"]').value`), '42')
  await evaluate(`document.querySelector('#header-audio-effects').dispatchEvent(new Event('change',{bubbles:true}))`)
  await wait(100)
  assert.equal(await soundCount(), beforePreview+1, 'Committing the slider plays one preview')
  await clickSelector('[aria-label="Mute sound effects"]')
  assert.equal(await evaluate(`document.querySelector('#header-audio-effects').value`), '0')
  await clickSelector('[aria-label="Unmute sound effects"]')
  assert.equal(await evaluate(`document.querySelector('#header-audio-effects').value`), '42', 'Channel unmute restores the previous level')
  await evaluate(`document.querySelector('#header-audio-effects').focus()`)
  await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 })
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('tipto-audio')).muted`), false, 'M is ignored while an input is focused')
  await clickSelector('.headerMute')
  assert.equal(await evaluate(`document.querySelector('.headerMute').getAttribute('aria-label')`), 'Unmute all')
  assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('tipto-audio'))`), {music:60,effects:42,muted:true})
  await clickSelector('.headerMenuPanel > .headerLeave')
  assert.equal(await evaluate(`document.querySelector('.headerLeaveConfirmation p').textContent`), 'Leave the game? A bot will take your place.')
  await clickSelector('.headerStay')
  assert.equal(await evaluate(`!!document.querySelector('.headerLeaveConfirmation')`), false, 'Stay cancels the inline confirmation')
  assert.equal(await evaluate('window.__quitCount'), 0, 'Stay does not send a quit request')
  await clickSelector('.headerMenuToggle')
  assert.equal(await evaluate(`!!document.querySelector('.headerMenuPanel')`), false, 'Menu toggles closed')
  await clickSelector('.headerMenuToggle')
  await clickSelector('.headerLogo')
  assert.equal(await evaluate(`!!document.querySelector('.headerMenuPanel')`), false, 'Outside clicks close Menu')
  await page('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 })
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem('tipto-audio')).muted`), false, 'M toggles global mute')
  await expectSound(() => evaluate(`(() => {
    const game=window.__gameFixture;
    game.revision++; game.status='finished'; game.winnerId='p1'; game.winnerIds=['p1'];
    window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game})});
  })()`), 'A player winning plays both celebration sounds', 2)
  const celebration = await evaluate('window.__soundEvents.slice(-2)')
  assert.deepEqual(celebration.map(event => new URL(event.src).pathname), ['/sounds/confetti.mp3','/sounds/victory.mp3'])
  assert.equal(celebration[0].startAt, celebration[1].startAt, 'The celebration sounds start together')
  assert.equal(await evaluate(`(() => {
    const canvas=document.querySelector('.winConfetti'), modal=document.querySelector('.winnerModal');
    const rect=canvas.getBoundingClientRect(), style=getComputedStyle(canvas), m=modal.getBoundingClientRect();
    return canvas.nextElementSibling===modal && canvas.width===Math.round(rect.width*devicePixelRatio) &&
      canvas.height===Math.round(rect.height*devicePixelRatio) && style.pointerEvents==='none' &&
      getComputedStyle(modal).zIndex==='1' && modal.contains(document.elementFromPoint(m.left+m.width/2,m.top+m.height/2));
  })()`), true, 'DPR-scaled confetti canvas sits behind the modal and does not intercept input')
  assert.ok(await evaluate('window.__confettiDraws>0'), 'The burst draws colored confetti')
  if (process.env.TIPTO_CONFETTI_SCREENSHOT) {
    const shot = await page('Page.captureScreenshot', { format: 'png' })
    await writeFile(process.env.TIPTO_CONFETTI_SCREENSHOT, Buffer.from(shot.data, 'base64'))
  }
  await expectSound(() => evaluate(`window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game:window.__gameFixture})})`), 'Repeated winning snapshots do not replay the celebration', 0)
  await clickSelector('.modalCloseButton')
  assert.equal(await evaluate(`document.querySelector('.winConfetti')===null && window.__confettiFrames.size===0`), true, 'Closing mid-burst removes the canvas and cancels its loop')
  const startRound = () => evaluate(`(() => {
    const game=window.__gameFixture;
    game.revision++; game.turnNumber++; game.status='playing'; game.winnerIds=[]; game.winnerId=null;
    window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game})});
  })()`)
  const finishRound = (tie = false) => evaluate(`(() => {
    const game=window.__gameFixture;
    game.revision++; game.status='finished'; game.winnerIds=${tie ? "['p0','p1']" : "['p0']"}; game.winnerId='p0';
    window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game})});
  })()`)
  await startRound()
  await finishRound(true)
  await wait(100)
  assert.equal(await evaluate(`document.querySelector('.winnerTitle').textContent`), "It's a tie!")
  assert.equal(await evaluate(`!!document.querySelector('.winConfetti')`), true, 'Ties also celebrate')
  // The shower tapers until 7000ms; keep waiting for the slowest remaining pieces to fall offscreen.
  for (let i=0; i<200; i++) {
    if (await evaluate('window.__confettiFrames.size===0')) break
    await wait(100)
  }
  assert.equal(await evaluate('window.__confettiFrames.size'), 0, 'Confetti stops requesting frames after all particles expire')
  assert.ok(await evaluate('window.__confettiBottomDraws>0'), 'Confetti drifts all the way to the bottom of the viewport')
  assert.equal(await evaluate('window.__confettiOpaque'), true, 'Confetti stays opaque instead of fading at a common height')
  const completedDraws = await evaluate('window.__confettiDraws')
  await evaluate(`window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game:window.__gameFixture})})`)
  await wait(100)
  assert.equal(await evaluate('window.__confettiDraws'), completedDraws, 'Leaderboard updates do not restart confetti')
  await clickSelector('.modalCloseButton')
  await page('Emulation.setEmulatedMedia', { features: [{ name:'prefers-reduced-motion', value:'reduce' }] })
  await startRound()
  await finishRound()
  await wait(100)
  assert.equal(await evaluate(`document.querySelector('.winnerTitle').textContent`), 'You Won!')
  assert.equal(await evaluate(`document.querySelector('.winConfetti')===null && document.querySelector('.winnerModal').getAnimations().length===0`), true, 'Reduced motion skips both confetti and the modal pop')
  await clickSelector('.modalCloseButton')
  await page('Emulation.setEmulatedMedia', { features: [] })
  await clickSelector('.headerMenuToggle')
  await clickSelector('.headerMenuPanel > .headerLeave')
  await clickSelector('.headerConfirmLeave')
  assert.equal(await evaluate('window.__quitCount'), 1, 'Confirming Leave sends exactly one quit request')
  assert.equal(await evaluate(`location.pathname`), '/', 'Leaving returns home')
  assert.equal(await evaluate(`!!document.querySelector('.headerMenuPanel')`), false)

  await page('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true })
  await page('Emulation.setTouchEmulationEnabled', { enabled: true })
  await page('Page.navigate', { url: `${base}/game/popover-test` })
  for (let i=0; i<100; i++) {
    if (await evaluate(`!!document.querySelector('.phoneGame .more')`)) break
    await wait(50)
  }
  assert.equal(await evaluate(`!!document.querySelector('.phoneGame')`), true, 'The phone game still renders at 375px')
  await finishRound()
  await wait(100)
  assert.equal(await evaluate(`(() => {
    const canvas=document.querySelector('.winConfetti'), modal=document.querySelector('.winnerModal');
    return canvas.getBoundingClientRect().width===375 && canvas.nextElementSibling===modal && window.__confettiDraws>0;
  })()`), true, 'The phone backdrop displays confetti behind the modal at 375px')
  await clickSelector('.modalCloseButton')
  await clickSelector('.phoneGame .more')
  assert.equal(await evaluate(`!!document.querySelector('.phoneGame .leaveBtn')`), true, 'The existing phone menu still exposes Leave room')
  await clickSelector('.phoneGame .leaveBtn')
  assert.equal(await evaluate('window.__quitCount'), 1, 'The phone Leave button still works')
  assert.equal(await evaluate(`location.pathname`), '/')
  await page('Emulation.setDeviceMetricsOverride', {width:1280,height:900,deviceScaleFactor:1,mobile:false})
  await page('Emulation.setTouchEmulationEnabled', {enabled:false})
  const openFinishedGame = async () => {
    await page('Page.navigate', {url:`${base}/game/popover-test`})
    for(let i=0;i<100;i++){
      if(await evaluate(`!!document.querySelector('.pieceCardGrid')`))break
      await wait(50)
    }
    await finishRound()
    await wait(100)
    await clickSelector('.modalCloseButton')
  }
  const expectRematchLobby = async () => {
    for(let i=0;i<100;i++){
      if(await evaluate(`!!document.querySelector('.lobbyOwnProfile input')`))break
      await wait(50)
    }
    assert.equal(await evaluate('location.pathname'), '/lobby/rematch-test', 'New game opens a different room in the lobby')
    assert.equal(await evaluate(`document.querySelector('.headerRoomCode strong').textContent.trim()`), 'rem atch-test')
    assert.equal(await evaluate(`document.querySelector('.lobbyOwnProfile input').value`), 'Player 0', 'The player keeps their profile')
    assert.deepEqual(await evaluate(`JSON.parse(localStorage.getItem('tipto-player-rematch-test'))`), {playerId:'p0',playerToken:'test'}, 'Credentials are transferred to the new room')
    assert.equal(await evaluate(`document.querySelector('.lobbyBoardCards button.selected')?.textContent.includes('Rooms')`), true, 'The new lobby retains the board setting')
  }
  await openFinishedGame()
  await clickSelector('.restartButton')
  await expectRematchLobby()
  assert.equal(await evaluate('window.__restartCount'), 1)
  await openFinishedGame()
  await evaluate(`localStorage.removeItem('tipto-player-rematch-test'); window.__gameFixture.revision++; window.__gameFixture.nextGameId='rematch-test'; window.__gameSocket.onmessage({data:JSON.stringify({type:'game_state',game:window.__gameFixture})})`)
  await expectRematchLobby()
  assert.equal(await evaluate('window.__restartCount'), 0, 'Other players follow the room redirect without creating another game')
  assert.deepEqual(errors, [], 'Browser runtime errors')
  console.log('Player pieces browser checks passed: placement, overlay, stable layout, filtering, sizing and dismissal')
} finally {
  if (command && ws?.readyState === WebSocket.OPEN) await command('Browser.close').catch(() => {})
  ws?.close()
  browser.kill()
}
