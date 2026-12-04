  const categoryArch = document.getElementById('rainbow-arch-area');
  const categoryPills = [...categoryArch.querySelectorAll('.category-pill')];
  const foodGrid = document.getElementById('food-grid');
  const originalCards = new Map([...foodGrid.children].map(card => [card.dataset.menuItem, card]));
  const itemTemplate = foodGrid.firstElementChild.cloneNode(true);
  let menuCards = [...foodGrid.children];
  const menuScroll = document.getElementById('menu-scroll-container');
  const emptyCategory = document.getElementById('empty-category');
  const categoryStep = 48;
  const categoryLoop = categoryStep * categoryPills.length;
  const arcWidth = 390;
  const arcHeight = 156;
  const arcCenterY = 182;
  const arcRadiusX = 220;
  const arcRadiusY = 147;
  const radiansPerDegree = Math.PI / 180;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let width = categoryArch.clientWidth;
  let height = categoryArch.clientHeight;
  let arcLengths = measureArc();
  let quarterLength = arcLengths[90];
  let rotation = 0;
  let targetRotation = 0;
  let animation = 0;
  let previousFrame;
  let wheelTimer;
  let gesture;
  let ignorePointerClick = false;
  let focusAfterMotion = false;
  let displayedCategory;
  let currentCategory = 'all';
  let pendingSelection;
  const categoryHistory = [];

  function measureArc() {
    const radiusX = arcRadiusX * width / arcWidth;
    const radiusY = arcRadiusY * height / arcHeight;
    const lengths = [0];
    // Measure a quarter of the rendered ellipse to keep button spacing uniform.
    for (let degree = 1; degree <= 90; degree++) {
      const angle = (degree - 0.5) * radiansPerDegree;
      const step = Math.hypot(radiusX * Math.cos(angle), radiusY * Math.sin(angle)) * radiansPerDegree;
      lengths.push(lengths[degree - 1] + step);
    }
    return lengths;
  }

  function wrap(value, period) {
    return ((value + period / 2) % period + period) % period - period / 2;
  }

  function layoutCategories(centerIndex) {
    const center = width / 2;
    const radiusX = arcRadiusX * width / arcWidth;
    const radiusY = arcRadiusY * height / arcHeight;
    categoryPills.forEach((pill, index) => {
      const position = wrap(index * categoryStep - rotation, categoryLoop);
      const fade = Math.max(0, Math.min(1, (82 - Math.abs(position)) / 26));
      pill.style.visibility = fade > 0 ? 'visible' : 'hidden';
      pill.style.pointerEvents = fade > 0.35 ? 'auto' : 'none';
      pill.tabIndex = index === centerIndex ? 0 : -1;
      if (!fade) return;

      const length = Math.abs(position) * quarterLength / 90;
      const next = arcLengths.findIndex(distance => distance > length);
      const fraction = (length - arcLengths[next - 1]) / (arcLengths[next] - arcLengths[next - 1]);
      const angle = Math.sign(position) * (next - 1 + fraction) * radiansPerDegree;
      const x = center + radiusX * Math.sin(angle);
      const y = arcCenterY * height / arcHeight - radiusY * Math.cos(angle);
      const tilt = Math.atan2(radiusY * Math.sin(angle), radiusX * Math.cos(angle)) / radiansPerDegree;
      pill.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) rotate(${tilt}deg)`;
      pill.style.opacity = fade * fade * (3 - 2 * fade);
    });
  }

  function queueCategoryFrame() {
    if (!animation) animation = requestAnimationFrame(renderCategoryFrame);
  }

  function renderCategoryFrame(now) {
    animation = 0;
    const elapsed = previousFrame === undefined ? 16 : Math.min(32, now - previousFrame);
    const immediate = gesture?.dragging || reducedMotion.matches;
    const remaining = targetRotation - rotation;
    const settled = immediate || Math.abs(remaining) < 0.15;
    rotation = settled ? targetRotation : rotation + remaining * (1 - Math.exp(-elapsed / 70));
    const slot = Math.round(rotation / categoryStep);
    const centerIndex = ((slot % categoryPills.length) + categoryPills.length) % categoryPills.length;
    const centeredPill = categoryPills[centerIndex];
    layoutCategories(centerIndex);
    displayCategory(centeredPill.dataset.cat);

    if (!settled) {
      previousFrame = now;
      queueCategoryFrame();
      return;
    }

    previousFrame = undefined;
    if (pendingSelection) {
      if (pendingSelection.remember && displayedCategory !== currentCategory) {
        categoryHistory.push(currentCategory);
      }
      currentCategory = displayedCategory;
      pendingSelection = undefined;
    }

    if (focusAfterMotion && !gesture?.dragging) {
      focusAfterMotion = false;
      centeredPill.focus({ preventScroll: true });
    }
  }

  function centerCategory(target, moveFocus = false, remember = true) {
    clearTimeout(wheelTimer);
    pendingSelection = { remember };
    targetRotation = target;
    focusAfterMotion = moveFocus || categoryArch.contains(document.activeElement);
    queueCategoryFrame();
  }

  function snapCategories(projectedRotation = targetRotation) {
    centerCategory(Math.round(projectedRotation / categoryStep) * categoryStep);
  }

  function backToPreviousCategory() {
    const previous = categoryHistory.pop();
    if (previous) selectCategory(previous, undefined, false);
  }

  function selectCategory(category, pill = categoryPills.find(button => button.dataset.cat === category), remember = true) {
    centerCategory(rotation + wrap(Number(pill.dataset.slot) * categoryStep - rotation, categoryLoop), false, remember);
  }

  function displayCategory(category) {
    if (category === displayedCategory) return;
    displayedCategory = category;
    categoryPills.forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.cat === category));
    });
    menuCards.forEach(card => {
      card.hidden = category !== 'all' && card.dataset.category !== category;
    });
    emptyCategory.hidden = menuCards.some(card => !card.hidden);
    menuScroll.scrollTop = 0;
  }

  function pointerPosition(event, bounds) {
    const x = ((event.clientX - bounds.left) * arcWidth / bounds.width - arcWidth / 2) / arcRadiusX;
    const y = (arcCenterY - (event.clientY - bounds.top) * arcHeight / bounds.height) / arcRadiusY;
    const angle = Math.atan2(x, y) / radiansPerDegree;
    const distance = Math.abs(angle);
    const quadrantAngle = distance > 90 ? 180 - distance : distance;
    const lower = Math.floor(quadrantAngle);
    const upper = Math.min(90, lower + 1);
    const length = arcLengths[lower] + (arcLengths[upper] - arcLengths[lower]) * (quadrantAngle - lower);
    const position = 90 * length / quarterLength;
    return Math.sign(angle) * (distance > 90 ? 180 - position : position);
  }

  categoryArch.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    clearTimeout(wheelTimer);
    pendingSelection = undefined;
    targetRotation = rotation;
    focusAfterMotion = false;
    ignorePointerClick = false;
    const bounds = categoryArch.getBoundingClientRect();
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      bounds,
      position: pointerPosition(event, bounds),
      time: event.timeStamp,
      velocity: 0,
      dragging: false
    };
  });

  window.addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    if (!gesture.dragging) {
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 6) return;
      gesture.dragging = true;
      ignorePointerClick = true;
      categoryArch.setPointerCapture(event.pointerId);
    }
    const position = pointerPosition(event, gesture.bounds);
    const delta = -wrap(position - gesture.position, 360);
    const elapsed = Math.max(1, event.timeStamp - gesture.time);
    const weight = 1 - Math.exp(-elapsed / 32);
    gesture.velocity += (delta / elapsed - gesture.velocity) * weight;
    gesture.position = position;
    gesture.time = event.timeStamp;
    targetRotation += delta;
    queueCategoryFrame();
  });

  function finishGesture(event) {
    if (gesture?.id !== event.pointerId) return;
    const canCoast = event.type === 'pointerup' && gesture.dragging && !reducedMotion.matches;
    const idle = Math.max(0, event.timeStamp - gesture.time);
    const coast = canCoast ? gesture.velocity * Math.exp(-idle / 45) * 95 : 0;
    const limit = categoryStep * 1.25;
    const projectedRotation = targetRotation + Math.max(-limit, Math.min(limit, coast));
    gesture = null;
    snapCategories(projectedRotation);
  }
  window.addEventListener('pointerup', finishGesture);
  window.addEventListener('pointercancel', finishGesture);
  categoryArch.addEventListener('lostpointercapture', finishGesture);

  categoryArch.addEventListener('wheel', event => {
    event.preventDefault();
    if (gesture) return;
    clearTimeout(wheelTimer);
    pendingSelection = undefined;
    focusAfterMotion = false;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
    targetRotation += Math.max(-categoryStep, Math.min(categoryStep, delta * multiplier * 0.32));
    queueCategoryFrame();
    wheelTimer = setTimeout(() => snapCategories(), 150);
  }, { passive: false });

  categoryArch.addEventListener('click', event => {
    const pill = event.target.closest('.category-pill');
    if (!pill || (ignorePointerClick && event.detail > 0)) return;
    selectCategory(pill.dataset.cat, pill);
  });

  categoryArch.addEventListener('keydown', event => {
    const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!direction) return;
    event.preventDefault();
    centerCategory(Math.round(targetRotation / categoryStep) * categoryStep + direction * categoryStep, true);
  });

  new ResizeObserver(() => {
    width = categoryArch.clientWidth;
    height = categoryArch.clientHeight;
    arcLengths = measureArc();
    quarterLength = arcLengths[90];
    queueCategoryFrame();
  }).observe(categoryArch);

  function renderMenu(items) {
    const fragment = document.createDocumentFragment();
    for (const item of items) {
      const original = originalCards.get(item.id);
      const card = original?.cloneNode(true) ?? itemTemplate.cloneNode(true);
      const image = card.querySelector('img');
      const title = card.querySelector('h3');
      const [metadata, price] = card.querySelectorAll('p');
      const add = card.querySelector('[data-add-item]');
      card.dataset.menuItem = item.id;
      card.dataset.category = item.group;
      title.textContent = item.name;
      metadata.textContent = item.metadata;
      metadata.hidden = !item.metadata;
      price.textContent = item.price;
      add.disabled = !item.canAdd;
      add.setAttribute('aria-label', item.actionLabel);
      add.title = item.actionLabel;
      if (item.imageUrl) {
        image.src = item.imageUrl;
        image.addEventListener('error', () => { image.hidden = true; }, { once: true });
      } else {
        image.remove();
      }
      fragment.append(card);
    }

    foodGrid.replaceChildren(fragment);
    menuCards = [...foodGrid.children];
    const category = displayedCategory ?? 'all';
    const scrollTop = menuScroll.scrollTop;
    displayedCategory = undefined;
    displayCategory(category);
    menuScroll.scrollTop = scrollTop;
  }

  document.addEventListener('cafe-menu-data', event => renderMenu(event.detail));
  document.addEventListener('cafe-cart-count', event => {
    const count = event.detail;
    const bag = document.querySelector('[data-action="cart"]');
    const badge = document.getElementById('cart-count');
    badge.hidden = count === 0;
    badge.textContent = count;
    bag.setAttribute('aria-label', count ? `Review order, ${count} ${count === 1 ? 'item' : 'items'}` : 'Review order');
  });

  function notifyHost(action, itemId) {
    document.dispatchEvent(new CustomEvent('cafe-menu-action', { detail: { action, itemId } }));
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-add-item')) {
      notifyHost('add', button.closest('article').dataset.menuItem);
      return;
    }

    switch (button.dataset.action) {
      case 'home': selectCategory('all'); break;
      case 'back': backToPreviousCategory(); break;
      case 'cart': notifyHost('cart'); break;
      case 'orders': notifyHost('orders'); break;
    }
  });

  selectCategory('all');
