import {diagramControl} from './diagram-links.js';

const MIN_SCALE = .15;
const MAX_SCALE = 2.5;
const WHEEL_IDLE_MS = 150;
const nodeAction = '.node-controls,.node-add,.node-add-sibling,.node-importance,.root-tap-area,.touch-node-actions,.mark-palette';
const FIT_CONTROL_SPACE = 52;
const clampScale = value => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value));

export function createTreeViewport(viewport, stage, zoomLabel, translate, {onTransform = () => {}, onManualMotion = () => {}} = {}) {
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;

  let touchInput = false;
  let controlScale, renderedTransform, renderedPercent;
  let fitSelection = false;
  let frame = 0, focusTextScale, restoring = false;
  let wheelZoomFrame = 0, wheelZoom;
  let wheelIdle = 0;
  const manualMotions = new Set();

  function pageScale() {
    return window.visualViewport?.scale || 1;
  }

  function editScale(textRatio, inPlace) {
    const zoom = pageScale();
    const labelScale = inPlace && focusTextScale !== undefined ? focusTextScale / zoom : scale;
    // The textarea uses a 16px font. Compensate for any zoom that would make it smaller on screen.
    return Math.max(labelScale, 1 / (textRatio * zoom));
  }

  function localizeZoomLabel() {
    zoomLabel.title = translate(fitSelection ? 'fitSubtree' : 'fitTree');
    zoomLabel.setAttribute('aria-label', translate(fitSelection ? 'zoomAndFitSubtree' : 'zoomAndFit', {
      percent: renderedPercent ?? 100
    }));
  }

  function setFitSelection(active) {
    if (fitSelection === active) return;
    fitSelection = active;
    localizeZoomLabel();
  }

  function clearWheelZoom() {
    if (wheelZoomFrame) cancelAnimationFrame(wheelZoomFrame);
    wheelZoomFrame = 0;
    const pending = wheelZoom;
    wheelZoom = undefined;
    return pending;
  }

  function noteManualMotion(kind) {
    if (!kind) return;
    const focused = viewport.ownerDocument?.activeElement;
    if (focused?.matches(':focus-visible') && focused.closest(nodeAction) && viewport.contains(focused)) return;
    const starting = !manualMotions.size;
    manualMotions.add(kind);
    if (starting) {
      viewport.classList.add('tree-camera-moving');
      onManualMotion(true);
    }
    if (kind === 'wheel') {
      clearTimeout(wheelIdle);
      wheelIdle = setTimeout(() => finishManualMotion('wheel'), WHEEL_IDLE_MS);
    }
  }

  function finishManualMotion(kind) {
    if (kind === 'wheel' || !kind) {
      clearTimeout(wheelIdle);
      wheelIdle = 0;
    }
    const wasMoving = manualMotions.size > 0;
    if (kind) manualMotions.delete(kind);
    else manualMotions.clear();
    if (wasMoving && !manualMotions.size) {
      commitWheelZoom();
      render(); // Restore the current reciprocal size while controls are still hidden.
      viewport.classList.remove('tree-camera-moving');
      onManualMotion(false);
    }
  }

  function render() {
    if (!manualMotions.size && (!touchInput || viewport.hasAttribute('data-root-only')) && controlScale !== scale) {
      controlScale = scale;
      stage.style.setProperty('--treepad-control-scale', String(1 / scale));
    }
    // Keep node boxes, line wrapping, and SVG paths in layout coordinates at every scale.
    const transform = `translate(${offsetX}px,${offsetY}px) scale(${scale})`;
    if (transform !== renderedTransform) {
      renderedTransform = transform;
      stage.style.transform = transform;
      onTransform();
    }
    if (focusTextScale !== undefined) {
      stage.style.setProperty('--treepad-edit-field-scale', String(focusTextScale / (scale * pageScale())));
    }
    const percent = scale < .1 ? Number((scale * 100).toPrecision(2)) : Math.round(scale * 100);
    if (percent !== renderedPercent) {
      renderedPercent = percent;
      zoomLabel.textContent = `${percent}%`;
      localizeZoomLabel();
    }
  }

  function setTouchInput(active) {
    if (touchInput === active) return;
    touchInput = active;
    render();
  }

  function clearFocus() {
    focusTextScale = undefined;
    restoring = false;
    stage.style.removeProperty('--treepad-edit-field-scale');
  }

  function cancelWheelZoom() {
    clearWheelZoom();
  }

  function commitWheelZoom() {
    const pending = clearWheelZoom();
    if (!pending) return;
    ({scale, x:offsetX, y:offsetY} = pending);
    render();
  }

  function stopAnimation() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (restoring) clearFocus();
  }

  function moveSmoothly(target, done) {
    if (frame) cancelAnimationFrame(frame);
    const from = {scale, x: offsetX, y: offsetY};
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 230;
    const started = performance.now();
    function paint(now) {
      const time = duration ? Math.min(1, Math.max(0, (now - started) / duration)) : 1;
      const eased = 1 - (1 - time) ** 3;
      scale = time === 1 ? target.scale : from.scale + (target.scale - from.scale) * eased;
      offsetX = time === 1 ? target.x : from.x + (target.x - from.x) * eased;
      offsetY = time === 1 ? target.y : from.y + (target.y - from.y) * eased;
      render();
      frame = time < 1 ? requestAnimationFrame(paint) : 0;
      if (!frame) done?.();
    }
    if (!duration || (from.scale === target.scale && from.x === target.x && from.y === target.y)) {
      paint(started + duration);
    } else frame = requestAnimationFrame(paint);
  }

  function focusNode(element, textRatio) {
    commitWheelZoom();
    stopAnimation();
    const original = {scale, x: offsetX, y: offsetY};
    focusTextScale = scale * pageScale();
    element.style.setProperty('--node-edit-enlargement', String(editScale(textRatio, true) / scale));
    render();

    let previousWidth, previousZoom;
    function reveal(topEdge) {
      const bounds = viewport.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const zoom = pageScale();
      // Keyboard resizes only the available height. Keep the same camera destination.
      if (bounds.width === previousWidth && zoom === previousZoom) return;
      previousWidth = bounds.width;
      previousZoom = zoom;
      const rect = element.getBoundingClientRect();
      const stageRect = stage.getBoundingClientRect();
      const left = (rect.left - stageRect.left) / scale, top = (rect.top - stageRect.top) / scale;
      const width = element.offsetWidth;
      const magnification = clampScale(Math.max(original.scale, Math.min(
        Math.max(1.15, original.scale * 1.25),
        (bounds.width - 16) / width
      )));
      const fieldScale = editScale(textRatio, true);
      moveSmoothly({
        scale: magnification,
        x: (bounds.width - width * fieldScale) / 2 - left * magnification,
        y: topEdge - bounds.top - top * magnification
      });
    }

    function restore(done) {
      restoring = true;
      moveSmoothly(original, () => {
        clearFocus();
        done?.();
      });
    }
    return {reveal, restore};
  }

  function fit({width, height, x = 0, y = 0}, {animate = false} = {}) {
    cancelWheelZoom();
    const bounds = viewport.getBoundingClientRect();
    if (bounds.width < 50 || bounds.height < 50) return;
    stopAnimation();
    if (animate) {
      // Even a document that needs a scale below the usual pinch limit must fit.
      const horizontalInset = Math.min(64, bounds.width / 2);
      const verticalInset = Math.min(88, bounds.height / 2);
      const targetScale = Math.min(1, (bounds.width - horizontalInset) / width,
        (bounds.height - verticalInset) / height);
      moveSmoothly({scale: targetScale, x: (bounds.width - width * targetScale) / 2 - x * targetScale,
        y: (bounds.height - height * targetScale) / 2 - y * targetScale});
      return;
    }
    scale = Math.min(1, Math.max(MIN_SCALE, Math.min(
      (bounds.width - 72 - FIT_CONTROL_SPACE) / width, (bounds.height - 60) / height)));
    offsetX = (bounds.width - width * scale - FIT_CONTROL_SPACE) / 2;
    offsetY = (bounds.height - height * scale) / 2;
    render();
  }

  function reveal({x, y, width, height}) {
    const bounds = viewport.getBoundingClientRect();
    if (bounds.width < 50 || bounds.height < 50) return;
    commitWheelZoom();
    stopAnimation();
    const toolbar = viewport.querySelector('.previewtools')?.getBoundingClientRect();
    const top = Math.max(12, (toolbar?.height ? toolbar.bottom - bounds.top : 0) + 12);
    const bottom = bounds.height - 12;
    const horizontalCenter = bounds.width / 2;
    const verticalCenter = bottom > top ? (top + bottom) / 2 : bounds.height / 2;
    moveSmoothly({scale, x: horizontalCenter - (x + width / 2) * scale,
      y: verticalCenter - (y + height / 2) * scale});
  }

  function panBy(deltaX, deltaY, motion) {
    if (motion && !deltaX && !deltaY) return;
    noteManualMotion(motion);
    const pending = clearWheelZoom();
    if (pending) ({scale, x:offsetX, y:offsetY} = pending);
    stopAnimation();
    offsetX += deltaX;
    offsetY += deltaY;
    render();
  }

  function startZoom(from, bounds = viewport.getBoundingClientRect(), motion) {
    commitWheelZoom();
    stopAnimation();
    const initialScale = scale;
    const anchorX = (from.x - bounds.left - offsetX) / scale;
    const anchorY = (from.y - bounds.top - offsetY) / scale;
    return (factor, to) => {
      cancelWheelZoom();
      const nextScale = Math.max(Math.min(initialScale, MIN_SCALE), Math.min(MAX_SCALE, initialScale * factor));
      const x = to.x - bounds.left - anchorX * nextScale;
      const y = to.y - bounds.top - anchorY * nextScale;
      if (nextScale !== scale || Math.abs(x-offsetX)>1e-6 || Math.abs(y-offsetY)>1e-6) noteManualMotion(motion);
      scale = nextScale;
      offsetX = x;
      offsetY = y;
      render();
    };
  }

  function zoomBetween(factor, from) {
    const activeScale = wheelZoom?.scale ?? scale;
    const nextScale = Math.max(Math.min(activeScale, MIN_SCALE), Math.min(MAX_SCALE, activeScale * factor));
    if (nextScale === activeScale) return;
    noteManualMotion('wheel');
    if (!wheelZoom) {
      stopAnimation();
      wheelZoom = {scale, x:offsetX, y:offsetY, bounds:viewport.getBoundingClientRect()};
      wheelZoomFrame = requestAnimationFrame(commitWheelZoom);
    }
    // Geometry readers continue to see the committed camera until its DOM
    // transform updates. Preserve each event's anchor and scale clamp.
    const current = wheelZoom;
    const x = from.x - current.bounds.left, y = from.y - current.bounds.top;
    const ratio = nextScale / current.scale;
    current.x = x - (x - current.x) * ratio;
    current.y = y - (y - current.y) * ratio;
    current.scale = nextScale;
  }

  function keepEditorVisible(input, controlsBottom, bottomInset) {
    commitWheelZoom();
    const bounds = viewport.getBoundingClientRect();
    const rect = input.getBoundingClientRect();
    const inset = 8;
    const left = bounds.left + inset, right = bounds.right - inset;
    const top = Math.max(bounds.top, controlsBottom) + inset, bottom = bounds.bottom - bottomInset;
    const dx = rect.left < left ? left - rect.left : Math.min(0, right - rect.right);
    const dy = rect.top < top ? top - rect.top : Math.min(0, bottom - rect.bottom);
    if (dx || dy) panBy(dx, dy);
  }

  return {fit, reveal, render, localizeZoomLabel, setFitSelection, panBy, startZoom, zoomBetween, keepEditorVisible, focusNode, setTouchInput, stopAnimation, cancelWheelZoom, finishManualMotion,
    editScale, get scale() { return scale; }, get camera() { return {x: offsetX, y: offsetY, scale}; }};

}

const point = event => ({x: event.clientX, y: event.clientY});
const distance = (first, second) => Math.hypot(second.x - first.x, second.y - first.y);
const midpoint = (first, second) => ({x: (first.x + second.x) / 2, y: (first.y + second.y) / 2});

export function attachDesktopTreeInput(viewport, camera, {basicTouch = false, signal} = {}) {
  let pan;

  function takeKeyboardControl(event) {
    if (event.type === 'keydown' ? event.key === 'Tab' || event.target.closest?.(nodeAction)
      : event.target.matches?.(':focus-visible') && event.target.closest?.(nodeAction)) camera.finishManualMotion();
  }
  viewport.addEventListener('keydown', takeKeyboardControl, {capture:true,signal});
  viewport.addEventListener('focusin', takeKeyboardControl, {capture:true,signal});
  viewport.addEventListener('click', event => {
    if (!viewport.classList.contains('tree-camera-moving') || !event.target.closest?.(nodeAction)) return;
    if (event.detail === 0) camera.finishManualMotion(); // Keyboard/assistive activation.
    else {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, {capture:true,signal});

  viewport.addEventListener('wheel', event => {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) camera.zoomBetween(Math.exp(-event.deltaY * .008), point(event));
    else camera.panBy(-event.deltaX, -event.deltaY, 'wheel');
  }, {passive: false, signal});

  viewport.addEventListener('pointerdown', event => {
    if ((!basicTouch && event.pointerType === 'touch') || event.button !== 0 ||
        event.target.closest('button,label,.node,.touch-node-actions,.mark-palette,.diagram-link-menu,.tree-link-popover,.drawing-menu,.text-editor,.kept-text')) return;
    pan = {id: event.pointerId, ...point(event)};
    viewport.setPointerCapture(event.pointerId);
    viewport.classList.add('panning');
  }, {signal});

  viewport.addEventListener('pointermove', event => {
    if (pan?.id !== event.pointerId) return;
    camera.panBy(event.clientX - pan.x, event.clientY - pan.y, 'pointer');
    Object.assign(pan, point(event));
  }, {signal});

  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    viewport.addEventListener(name, event => {
      if (pan?.id !== event.pointerId) return;
      pan = undefined;
      viewport.classList.remove('panning');
      camera.finishManualMotion('pointer');
    }, {signal});
  }
}

export function attachTouchTreeInput(viewport, camera, {onTap, onDoubleTap, onMode, onGestureStart, onGestureEnd,
  acceptButtonPress = () => true, signal}) {
  const touches = new Map();
  let mode, tapTarget, tapTime, lastTap, first, second, zoom, initialDistance;
  let frame = 0, panX = 0, panY = 0;
  // The touch that the next synthesized click belongs to. Its click may only activate the button it started on.
  let press;

  function paint() {
    frame = 0;
    if (mode === 'pinch') {
      zoom(distance(first, second) / initialDistance, midpoint(first, second));
    } else if (mode === 'pan') {
      camera.panBy(panX, panY, 'touch');
      panX = panY = 0;
    }
  }

  function startPinch() {
    [first, second] = touches.values();
    initialDistance = Math.max(distance(first, second), 1);
    zoom = camera.startZoom(midpoint(first, second), undefined, 'touch');
    mode = 'pinch';
  }

  viewport.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch') {
      press = undefined;
      return;
    }
    if (!touches.size) onMode();
    if (!touches.size) {
      const button = event.target.closest('button');
      press = {button, accepted: !button || acceptButtonPress(button), handled: false};
    }
    if (!touches.size && event.target.closest('button,input,textarea,.previewtools,.touch-node-actions,.mark-palette,.diagram-link-menu,.tree-link-popover,.drawing-menu,.text-editor,.kept-text')) {
      lastTap = undefined;
      return;
    }
    event.preventDefault();
    viewport.setPointerCapture(event.pointerId);
    touches.set(event.pointerId, point(event));
    if (touches.size === 1) {
      mode = 'tap';
      tapTarget = event.target;
      tapTime = event.timeStamp;
    } else if (touches.size === 2) {
      if (mode === 'tap') onGestureStart();
      lastTap = tapTarget = undefined;
      if (frame) {
        cancelAnimationFrame(frame);
        paint();
      }
      startPinch();
    }
  }, {capture: true, signal});

  viewport.addEventListener('pointermove', event => {
    const previous = touches.get(event.pointerId);
    if (!previous) return;
    const deltaX = event.clientX - previous.x, deltaY = event.clientY - previous.y;
    if (mode === 'tap') {
      if (Math.hypot(deltaX, deltaY) < 7) return;
      mode = 'pan';
      lastTap = tapTarget = undefined;
      onGestureStart();
    }
    previous.x = event.clientX;
    previous.y = event.clientY;
    if (mode === 'pan') {
      panX += deltaX;
      panY += deltaY;
    }
    if (!frame && (mode === 'pan' || previous === first || previous === second)) {
      frame = requestAnimationFrame(paint);
    }
  }, {signal});

  function finish(event, cancelled) {
    const ending = touches.get(event.pointerId);
    if (!ending) return;
    if (frame) {
      cancelAnimationFrame(frame);
      if (!cancelled) paint();
      else frame = panX = panY = 0;
    }
    touches.delete(event.pointerId);
    if (mode === 'tap' && !cancelled) {
      if (press) press.handled = true;
      const node = tapTarget.closest('.node');
      // A press held this long is not half of a double tap (it no longer opens links, #411).
      const held = event.timeStamp - tapTime >= 500;
      if (tapTarget.closest(diagramControl)) {
        // A diagram link is independent of the containing Treepad node's double-tap-to-edit gesture.
        lastTap = undefined;
        onTap(tapTarget);
      } else if (!held && node && lastTap?.node === node && event.timeStamp - lastTap.time <= 330) {
        lastTap = undefined;
        onDoubleTap(node, tapTarget);
      } else {
        lastTap = node && !held ? {node, time: event.timeStamp} : undefined;
        onTap(tapTarget);
      }
    }
    if (mode !== 'tap' && !touches.size) {camera.finishManualMotion('touch');onGestureEnd();}
    if (cancelled) lastTap = undefined;
    if (touches.size > 1 && (ending === first || ending === second)) startPinch();
    if (touches.size === 1) mode = 'pan';
    if (!touches.size) mode = tapTarget = first = second = zoom = undefined;
  }

  viewport.addEventListener('pointerup', event => finish(event, false), {signal});
  viewport.addEventListener('pointercancel', event => finish(event, true), {signal});
  viewport.addEventListener('click', event => {
    if (!press || !event.detail) return;
    const {button, accepted, handled} = press;
    press = undefined;
    // The tree or its controls can move between touchstart and the synthesized click, so the click can land
    // on a button that was not under the finger when the touch began. Only the button that was pressed may act.
    if (handled || !accepted || event.target.closest('button') !== button) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, {capture: true, signal});
  viewport.addEventListener('lostpointercapture', event => {
    if (event.target === viewport) finish(event, true);
  }, {signal});

  return function cancelTouches() {
    const ids = [...touches.keys()];
    touches.clear();
    for (const id of ids) {
      if (viewport.hasPointerCapture(id)) viewport.releasePointerCapture(id);
    }
    if (frame) cancelAnimationFrame(frame);
    if (mode && mode !== 'tap') {camera.finishManualMotion('touch');onGestureEnd();}
    frame = panX = panY = 0;
    mode = tapTarget = lastTap = first = second = zoom = undefined;
  };
}
