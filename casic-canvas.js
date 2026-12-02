// ==========================================
// CASIC Canvas 描画エンジン (casic-canvas.js)
// ==========================================

const casicCanvas = (function() {
    let windowEl = null;
    let headerEl = null;
    let canvasEl = null;
    let ctx = null;
    let offscreenCanvas = null;
    let offCtx = null;
    let sharpCanvas = null;
    let sharpCtx = null;
    
    let canvasWidth = 480;
    let canvasHeight = 360;
    let isAntiAlias = true;
    let isFullscreen = false;

    let isDragging = false;
    let dragStartX = 0, dragStartY = 0, winStartX = 0, winStartY = 0;
    let isCanvasDragging = false;

    function updateMouseCoordsFromEvent(e, targetCanvas) {
        if (!targetCanvas || typeof keyInputState === 'undefined') return;
        const rect = targetCanvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;

        const relX = (e.clientX - rect.left) / rect.width;
        const relY = (e.clientY - rect.top) / rect.height;

        const casicX = Math.floor(relX * canvasWidth);
        const casicY = Math.floor((1 - relY) * canvasHeight);

        keyInputState.mouseX = Math.max(0, Math.min(canvasWidth - 1, casicX));
        keyInputState.mouseY = Math.max(0, Math.min(canvasHeight - 1, casicY));
    }

    function init() {
        windowEl = document.getElementById('canvas-floating-window');
        headerEl = document.getElementById('canvas-floating-header');
        canvasEl = document.getElementById('casic-main-canvas');
        if (!windowEl || !headerEl || !canvasEl) return;

        ctx = canvasEl.getContext('2d', { alpha: false });
        offscreenCanvas = document.createElement('canvas');
        offscreenCanvas.width = canvasWidth;
        offscreenCanvas.height = canvasHeight;
        offCtx = offscreenCanvas.getContext('2d', { alpha: false });

        sharpCanvas = document.createElement('canvas');
        sharpCanvas.width = canvasWidth;
        sharpCanvas.height = canvasHeight;
        sharpCtx = sharpCanvas.getContext('2d', { willReadFrequently: true });
        
        resetCanvasState();

        headerEl.addEventListener('pointerdown', function(e) { if (e.button !== 0 || isFullscreen) return; startDrag(e); });
        canvasEl.addEventListener('pointerdown', function(e) {
            updateMouseCoordsFromEvent(e, canvasEl);
            if (e.button !== 2 || isFullscreen) return;
            isCanvasDragging = true;
            startDrag(e);
            canvasEl.style.cursor = 'grabbing';
        });
        document.addEventListener('pointermove', function(e) {
            if (canvasEl && windowEl && !windowEl.classList.contains('hidden')) {
                updateMouseCoordsFromEvent(e, canvasEl);
            }
            onDragMove(e);
        });
        document.addEventListener('pointerup', onDragEnd);
        canvasEl.addEventListener('contextmenu', e => e.preventDefault());

        const fsBtn = document.getElementById('btn-canvas-fullscreen');
        if (fsBtn) fsBtn.addEventListener('click', toggleFullscreen);
        document.addEventListener('keydown', function(e) { if (e.key === 'Escape' && isFullscreen) toggleFullscreen(); });
    }

    function startDrag(e) {
        isDragging = true;
        dragStartX = e.clientX; dragStartY = e.clientY;
        const rect = windowEl.getBoundingClientRect();
        winStartX = rect.left; winStartY = rect.top;
        e.preventDefault();
    }

    function onDragMove(e) {
        if (!isDragging) return;
        const dx = e.clientX - dragStartX, dy = e.clientY - dragStartY;
        let newX = winStartX + dx, newY = winStartY + dy;
        const maxX = window.innerWidth - 40, maxY = window.innerHeight - 40;
        
        if (newX > maxX) newX = maxX;
        if (newY > maxY) newY = maxY;
        if (newX < -windowEl.offsetWidth + 40) newX = -windowEl.offsetWidth + 40;
        if (newY < 0) newY = 0;

        windowEl.style.left = newX + 'px';
        windowEl.style.top = newY + 'px';
    }

    function onDragEnd() {
        if (isDragging) isDragging = false;
        if (isCanvasDragging) { isCanvasDragging = false; canvasEl.style.cursor = 'default'; }
    }

    function toggleVisibility() {
        if (!windowEl) init();
        if (!windowEl) return;
        if (windowEl.classList.contains('hidden')) {
            windowEl.classList.remove('hidden');
            if (!isFullscreen) {
                const rect = windowEl.getBoundingClientRect();
                const cx = Math.max(10, (window.innerWidth - rect.width) / 2);
                const cy = Math.max(10, (window.innerHeight - rect.height) / 2);
                windowEl.style.left = cx + 'px'; windowEl.style.top = cy + 'px';
            }
        } else {
            windowEl.classList.add('hidden');
            if (isFullscreen) toggleFullscreen();
        }
    }

    function show() {
        if (!windowEl) init();
        if (windowEl && windowEl.classList.contains('hidden')) toggleVisibility();
    }

    function toggleFullscreen() {
        if (!windowEl) return;
        isFullscreen = !isFullscreen;
        if (isFullscreen) {
            windowEl.classList.add('canvas-fullscreen');
            adjustCanvasScale(); 
            window.addEventListener('resize', adjustCanvasScale);
        } else {
            windowEl.classList.remove('canvas-fullscreen');
            window.removeEventListener('resize', adjustCanvasScale);
            canvasEl.style.transform = ''; 
            canvasEl.style.transformOrigin = 'top left';
            canvasEl.style.width = ''; 
            canvasEl.style.height = '';
        }
        updateVisualScale();
    }
    
    function adjustCanvasScale() {
        if (!isFullscreen || !canvasEl) return;
        const winWidth = window.innerWidth;
        const winHeight = window.innerHeight;
        const scale = Math.min(winWidth / canvasWidth, winHeight / canvasHeight);
        
        canvasEl.style.transformOrigin = 'center center';
        canvasEl.style.transform = `scale(${scale})`;
        canvasEl.style.width = canvasWidth + 'px';
        canvasEl.style.height = canvasHeight + 'px';
    }

    function updateVisualScale() {
        if (!canvasEl) return;
        if (isFullscreen) return;
        
        const MIN_SIZE = 240;
        let displayW = canvasWidth;
        let displayH = canvasHeight;
        
        if (canvasWidth < MIN_SIZE || canvasHeight < MIN_SIZE) {
            const scale = Math.max(MIN_SIZE / canvasWidth, MIN_SIZE / canvasHeight);
            displayW = Math.round(canvasWidth * scale);
            displayH = Math.round(canvasHeight * scale);
        }
        
        canvasEl.style.width = displayW + 'px';
        canvasEl.style.height = displayH + 'px';
    }

    function updateImageRendering() {
        if (canvasEl) {
            canvasEl.style.imageRendering = 'pixelated';
        }
        if (typeof popupWindows !== 'undefined' && popupWindows.canvas && !popupWindows.canvas.closed) {
            const pCanv = popupWindows.canvas.document.getElementById('popup-canvas');
            if (pCanv) pCanv.style.imageRendering = 'pixelated';
        }
    }

    function resetCanvasState() {
        if (!offCtx) return;
        setSize(480, 360);
        setSmooth(true);
        clear('#ffffff');
        flush();
    }

    function setSize(w, h) {
        canvasWidth = Math.max(1, Math.trunc(w));
        canvasHeight = Math.max(1, Math.trunc(h));
        
        if (canvasEl) { canvasEl.width = canvasWidth; canvasEl.height = canvasHeight; }
        if (offscreenCanvas) { offscreenCanvas.width = canvasWidth; offscreenCanvas.height = canvasHeight; }
        if (sharpCanvas) { sharpCanvas.width = canvasWidth; sharpCanvas.height = canvasHeight; }
        
        const titleEl = document.getElementById('canvas-title');
        if (titleEl) titleEl.textContent = 'Canvas (' + canvasWidth + 'x' + canvasHeight + ')';
        
        if (isFullscreen) {
            adjustCanvasScale();
        }
        updateVisualScale();
        updateImageRendering();
        
        clear('#ffffff');
        flush();
    }

    function setSmooth(isSmooth) {
        isAntiAlias = !!isSmooth;
        if (offCtx) offCtx.imageSmoothingEnabled = isAntiAlias;
        if (ctx) ctx.imageSmoothingEnabled = isAntiAlias;
        updateImageRendering();
    }

    function drawSharp(userAlpha, drawFn) {
        if (!offCtx) return;
        const alphaVal = (userAlpha !== undefined && userAlpha !== null && userAlpha !== '') ? Number(userAlpha) : 1;
        if (alphaVal <= 0) return;

        if (isAntiAlias) {
            offCtx.save();
            offCtx.globalAlpha = Math.max(0, Math.min(1, alphaVal));
            drawFn(offCtx);
            offCtx.restore();
            return;
        }

        if (!sharpCanvas || !sharpCtx) {
            sharpCanvas = document.createElement('canvas');
            sharpCanvas.width = canvasWidth;
            sharpCanvas.height = canvasHeight;
            sharpCtx = sharpCanvas.getContext('2d', { willReadFrequently: true });
        }
        if (sharpCanvas.width !== canvasWidth || sharpCanvas.height !== canvasHeight) {
            sharpCanvas.width = canvasWidth;
            sharpCanvas.height = canvasHeight;
        }

        sharpCtx.clearRect(0, 0, canvasWidth, canvasHeight);
        sharpCtx.save();
        sharpCtx.imageSmoothingEnabled = false;
        sharpCtx.globalAlpha = 1.0;
        drawFn(sharpCtx);
        sharpCtx.restore();

        const imgData = sharpCtx.getImageData(0, 0, canvasWidth, canvasHeight);
        const data = imgData.data;
        const targetA = Math.max(0, Math.min(255, Math.round(alphaVal * 255)));

        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] >= 127) {
                data[i + 3] = targetA;
            } else {
                data[i + 3] = 0;
            }
        }

        sharpCtx.putImageData(imgData, 0, 0);
        offCtx.save();
        offCtx.globalAlpha = 1.0;
        offCtx.imageSmoothingEnabled = false;
        offCtx.drawImage(sharpCanvas, 0, 0);
        offCtx.restore();
    }

    function clear(colorStr) {
        if (!offCtx) return;
        offCtx.save();
        offCtx.fillStyle = colorStr || '#ffffff';
        offCtx.fillRect(0, 0, canvasWidth, canvasHeight);
        offCtx.restore();
    }

    function flush() {
        if (!ctx || !offscreenCanvas) return;
        ctx.drawImage(offscreenCanvas, 0, 0);
        
        if (typeof syncPopupCanvas === 'function') syncPopupCanvas();
        updateImageRendering();
    }

    // マス (casicX, casicY) の中心を指す Canvas 内部座標へ変換
    function transformX(casicX) { return casicX + 0.5; }
    function transformY(casicY) { return canvasHeight - 0.5 - casicY; }

    function getPixelColorHex(x, y) {
        if (!offCtx) return "#ffffff";
        const cx = Math.trunc(x);
        const cy = Math.trunc(canvasHeight - 1 - y);
        if (cx < 0 || cx >= canvasWidth || cy < 0 || cy >= canvasHeight) return "#ffffff";
        
        const pixel = offCtx.getImageData(cx, cy, 1, 1).data;
        const r = pixel[0].toString(16).padStart(2, '0');
        const g = pixel[1].toString(16).padStart(2, '0');
        const b = pixel[2].toString(16).padStart(2, '0');
        return '#' + r + g + b;
    }

    return {
        init: init, toggleVisibility: toggleVisibility, show: show, toggleFullscreen: toggleFullscreen,
        reset: resetCanvasState, setSize: setSize, setSmooth: setSmooth, clear: clear, flush: flush,
        transformX: transformX, transformY: transformY, getPixelColorHex: getPixelColorHex,
        isSmooth: function() { return isAntiAlias; },
        drawSharp: drawSharp,
        getOffscreenCtx: function() { return offCtx; },
        getOffscreenCanvas: function() { return offscreenCanvas; },
        getWidth: function() { return canvasWidth; }, getHeight: function() { return canvasHeight; }
    };
})();

window.addEventListener('DOMContentLoaded', casicCanvas.init);