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
  let settling;
  let wheelTimer;
  let wheelFrameAt;
  let gesture;
  let ignorePointerClick = false;
  let focusAfterMotion = false;
  let displayedCategory;
  let menuReveal;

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

  function layoutCategories() {
    const center = width / 2;
    const radiusX = arcRadiusX * width / arcWidth;
    const radiusY = arcRadiusY * height / arcHeight;
    categoryPills.forEach((pill, index) => {
      const position = wrap(index * categoryStep - rotation, categoryLoop);
      const fade = Math.max(0, Math.min(1, (82 - Math.abs(position)) / 26));
      pill.style.visibility = fade > 0 ? 'visible' : 'hidden';
      pill.style.pointerEvents = fade > 0.35 ? 'auto' : 'none';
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
    if (wheelTimer !== undefined) {
      const elapsed = wheelFrameAt === undefined ? 16 : Math.min(32, now - wheelFrameAt);
      wheelFrameAt = now;
      const remaining = targetRotation - rotation;
      if (!reducedMotion.matches) {
        rotation += remaining * (1 - Math.exp(-elapsed / 55));
        layoutCategories();
        if (Math.abs(remaining) > 0.1) queueCategoryFrame();
      }
      return;
    }
    if (settling) {
      settling.startedAt ??= now;
      const progress = reducedMotion.matches ? 1 : Math.min(1, (now - settling.startedAt) / settling.duration);
      const remaining = 1 - progress;
      // Match the release speed, then ease to zero at the resting category.
      const eased = progress * progress * (3 - 2 * progress) + settling.slope * progress * remaining * remaining;
      rotation = settling.from + (targetRotation - settling.from) * eased;
      if (progress === 1) settling = undefined;
    }
    layoutCategories();
    if (settling) {
      queueCategoryFrame();
      return;
    }
    if (gesture) return;

    const slot = Math.round(rotation / categoryStep);
    const centerIndex = ((slot % categoryPills.length) + categoryPills.length) % categoryPills.length;
    const centeredPill = categoryPills[centerIndex];
    categoryPills.forEach((pill, index) => {
      pill.tabIndex = index === centerIndex ? 0 : -1;
    });
    displayCategory(centeredPill.dataset.cat);

    if (focusAfterMotion) {
      focusAfterMotion = false;
      centeredPill.focus({ preventScroll: true });
    }
  }

  function stopWheel() {
    clearTimeout(wheelTimer);
    wheelTimer = undefined;
    wheelFrameAt = undefined;
  }

  function centerCategory(target, moveFocus = false, velocity = 0) {
    stopWheel();
    targetRotation = target;
    const distance = target - rotation;
    const duration = Math.min(560, 280 + Math.abs(distance) * 3);
    settling = distance === 0 ? undefined : {
      from: rotation,
      duration,
      slope: Math.max(0, Math.min(3, velocity * duration / distance)),
    };
    focusAfterMotion = moveFocus || categoryArch.contains(document.activeElement);
    queueCategoryFrame();
  }

  function selectCategory(pill) {
    centerCategory(rotation + wrap(Number(pill.dataset.slot) * categoryStep - rotation, categoryLoop));
  }

  function displayCategory(category) {
    if (category === displayedCategory) return;
    const changedCategory = displayedCategory !== undefined;
    displayedCategory = category;
    categoryPills.forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.cat === category));
    });
    menuCards.forEach(card => {
      card.hidden = category !== 'all' && card.dataset.category !== category;
    });
    emptyCategory.hidden = menuCards.some(card => !card.hidden);
    menuScroll.scrollTop = 0;
    menuReveal?.cancel();
    if (changedCategory && !reducedMotion.matches) {
      // Fade the visible menu area in place after the wheel settles.
      menuReveal = menuScroll.animate?.(
        [{ opacity: 0.6 }, { opacity: 1 }],
        { duration: 180, easing: 'ease-out' },
      );
    }
  }

  categoryArch.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    stopWheel();
    settling = undefined;
    focusAfterMotion = false;
    ignorePointerClick = false;
    gesture = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startRotation: rotation,
      position: rotation,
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
    const position = gesture.startRotation + (gesture.x - event.clientX) * categoryStep / Math.max(1, width / 3);
    const elapsed = Math.max(1, event.timeStamp - gesture.time);
    const speed = (position - gesture.position) / elapsed;
    gesture.velocity += (speed - gesture.velocity) * (1 - Math.exp(-elapsed / 48));
    gesture.position = position;
    gesture.time = event.timeStamp;
    if (!reducedMotion.matches) {
      rotation = position;
      queueCategoryFrame();
    }
  });

  function finishGesture(event) {
    if (gesture?.id !== event.pointerId) return;
    const velocity = event.type === 'pointerup' && gesture.dragging && !reducedMotion.matches
      ? gesture.velocity * Math.exp(-Math.max(0, event.timeStamp - gesture.time) / 55)
      : 0;
    const coast = Math.max(-categoryStep, Math.min(categoryStep, velocity * 145));
    const destination = Math.round((gesture.position + coast) / categoryStep) * categoryStep;
    gesture = null;
    centerCategory(destination, false, velocity);
  }
  window.addEventListener('pointerup', finishGesture);
  window.addEventListener('pointercancel', finishGesture);
  categoryArch.addEventListener('lostpointercapture', event => {
    // A touch that starts on a pill transfers its implicit capture to the arch.
    if (event.target === categoryArch) finishGesture(event);
  });

  categoryArch.addEventListener('wheel', event => {
    event.preventDefault();
    if (gesture) return;
    if (wheelTimer === undefined) targetRotation = rotation;
    clearTimeout(wheelTimer);
    settling = undefined;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
    targetRotation += delta * multiplier * categoryStep / Math.max(1, width / 3);
    wheelTimer = setTimeout(() => {
      centerCategory(Math.round(targetRotation / categoryStep) * categoryStep);
    }, 140);
    queueCategoryFrame();
  }, { passive: false });

  categoryArch.addEventListener('click', event => {
    const pill = event.target.closest('.category-pill');
    if (!pill || (ignorePointerClick && event.detail > 0)) return;
    selectCategory(pill);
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
      case 'cart': notifyHost('cart'); break;
    }
  });

  displayCategory('all');
  queueCategoryFrame();
