export class UI2D {
  constructor(tour, callbacks) {
    this.tour = tour;
    this.cb = callbacks;
    this.activeSceneId = tour.defaultSceneId;
    this.activeMapId = tour.maps?.[0]?.id || null;
    this.radarEl = null;
    this.toastTimer = null;

    this.buildDOM();
  }

  buildDOM() {
    const root = document.getElementById('hud-root');
    root.innerHTML = `
      <div id="loading-bar"></div>
      <div class="hud-top">
        <div class="hud-brand">
          <div class="hud-tour-name">${this.escape(this.tour.title)}</div>
          <div class="hud-scene-title" id="hud-scene-title">Memuat...</div>
        </div>
        <div class="hud-actions">
          <button class="hud-btn" id="btn-rooms">Ruangan</button>
          <button class="hud-btn" id="btn-map">Denah</button>
          <button class="hud-btn" id="btn-audio" style="display:${this.tour.audio ? 'inline-flex' : 'none'}">Audio: Off</button>
          <button class="hud-btn vr-primary" id="btn-vr">Cek VR...</button>
        </div>
      </div>

      <aside class="drawer hidden" id="rooms-drawer">
        <div class="drawer-header">
          <span>Daftar Ruangan</span>
          <button class="hud-btn" id="btn-close-rooms" style="padding:4px 10px;font-size:12px;">✕</button>
        </div>
        <div class="drawer-body" id="rooms-body"></div>
      </aside>

      <section class="map-panel hidden" id="map-panel">
        <div class="map-tabs" id="map-tabs"></div>
        <div class="map-stage">
          <div class="map-canvas-wrap" id="map-wrap"></div>
        </div>
      </section>

      <div class="toast" id="hud-toast"></div>
    `;

    this.elLoading = document.getElementById('loading-bar');
    this.elTitle = document.getElementById('hud-scene-title');
    this.elBtnRooms = document.getElementById('btn-rooms');
    this.elBtnMap = document.getElementById('btn-map');
    this.elBtnAudio = document.getElementById('btn-audio');
    this.elBtnVR = document.getElementById('btn-vr');
    this.elDrawer = document.getElementById('rooms-drawer');
    this.elMapPanel = document.getElementById('map-panel');
    this.elToast = document.getElementById('hud-toast');

    this.elBtnRooms.onclick = () => {
      this.elDrawer.classList.toggle('hidden');
      this.elBtnRooms.classList.toggle('active', !this.elDrawer.classList.contains('hidden'));
    };
    document.getElementById('btn-close-rooms').onclick = () => {
      this.elDrawer.classList.add('hidden');
      this.elBtnRooms.classList.remove('active');
    };

    this.elBtnMap.onclick = () => {
      this.elMapPanel.classList.toggle('hidden');
      this.elBtnMap.classList.toggle('active', !this.elMapPanel.classList.contains('hidden'));
    };

    this.elBtnAudio.onclick = () => this.cb.onToggleAudio?.();
    this.elBtnVR.onclick = () => this.cb.onEnterVR?.();

    this.renderRoomsList();
    this.renderMapTabs();
    this.renderActiveMap();
  }

  escape(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  renderRoomsList() {
    const body = document.getElementById('rooms-body');
    const sceneMap = new Map(this.tour.scenes.map((s) => [s.id, s]));
    body.innerHTML = '';

    for (const grp of this.tour.groups || []) {
      const wrap = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'group-title';
      title.textContent = grp.label;
      wrap.appendChild(title);

      const grid = document.createElement('div');
      grid.className = 'room-list';
      for (const item of grp.items) {
        const sc = sceneMap.get(item.sceneId);
        const btn = document.createElement('button');
        btn.className = 'room-card';
        btn.dataset.sceneId = item.sceneId;
        btn.innerHTML = `
          <img loading="lazy" src="${sc?.smallThumbnail || sc?.thumbnail || ''}" alt="${this.escape(item.label)}"/>
          <span>${this.escape(item.label)}</span>
        `;
        btn.onclick = () => {
          this.cb.onSelectScene?.(item.sceneId);
        };
        grid.appendChild(btn);
      }
      wrap.appendChild(grid);
      body.appendChild(wrap);
    }
  }

  renderMapTabs() {
    const tabs = document.getElementById('map-tabs');
    tabs.innerHTML = '';
    for (const m of this.tour.maps || []) {
      const btn = document.createElement('button');
      btn.className = `map-tab${m.id === this.activeMapId ? ' active' : ''}`;
      btn.textContent = m.label;
      btn.onclick = () => {
        this.activeMapId = m.id;
        this.renderMapTabs();
        this.renderActiveMap();
      };
      tabs.appendChild(btn);
    }
  }

  renderActiveMap() {
    const wrap = document.getElementById('map-wrap');
    const map = (this.tour.maps || []).find((m) => m.id === this.activeMapId);
    wrap.innerHTML = '';
    this.radarEl = null;
    if (!map) return;

    const img = document.createElement('img');
    img.src = map.image;
    img.alt = map.label;
    wrap.appendChild(img);

    const activePin = map.pins.find((p) => p.sceneId === this.activeSceneId);
    if (activePin) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'map-radar');
      svg.setAttribute('viewBox', '0 0 64 64');
      svg.style.left = `${(activePin.x / map.width) * 100}%`;
      svg.style.top = `${(activePin.y / map.height) * 100}%`;
      svg.innerHTML = `<path d="M32,32 L14,6 A32,32 0 0,1 50,6 Z" fill="rgba(56,189,248,0.45)"/>`;
      wrap.appendChild(svg);
      this.radarEl = { el: svg, baseAngle: activePin.angle || 0 };
    }

    for (const pin of map.pins) {
      const el = document.createElement('button');
      el.className = `map-pin${pin.sceneId === this.activeSceneId ? ' active' : ''}`;
      el.style.left = `${(pin.x / map.width) * 100}%`;
      el.style.top = `${(pin.y / map.height) * 100}%`;
      el.title = pin.label;
      el.onclick = () => this.cb.onSelectScene?.(pin.sceneId);
      wrap.appendChild(el);
    }
  }

  updateRadar(yawDeg) {
    if (!this.radarEl) return;
    const angle = yawDeg + this.radarEl.baseAngle;
    this.radarEl.el.style.transform = `rotate(${angle}deg)`;
  }

  setScene(scene) {
    this.activeSceneId = scene.id;
    this.elTitle.textContent = scene.title;
    document.querySelectorAll('.room-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.sceneId === scene.id);
    });
    if (scene.mapPin?.mapId && scene.mapPin.mapId !== this.activeMapId) {
      this.activeMapId = scene.mapPin.mapId;
      this.renderMapTabs();
    }
    this.renderActiveMap();
  }

  setAudioState(playing) {
    this.elBtnAudio.textContent = playing ? 'Audio: On' : 'Audio: Off';
    this.elBtnAudio.classList.toggle('active', playing);
  }

  setLoadingProgress(ratio) {
    if (ratio >= 1 || ratio <= 0) {
      this.elLoading.style.width = ratio >= 1 ? '100%' : '0%';
      setTimeout(() => {
        this.elLoading.classList.remove('active');
        this.elLoading.style.width = '0%';
      }, 220);
    } else {
      this.elLoading.classList.add('active');
      this.elLoading.style.width = `${Math.max(12, Math.round(ratio * 100))}%`;
    }
  }

  setVRButtonState({ supported, presenting, insecureLan }) {
    if (presenting) {
      this.elBtnVR.textContent = 'Keluar VR';
      this.elBtnVR.disabled = false;
    } else if (supported) {
      this.elBtnVR.textContent = 'Enter VR (Quest 3)';
      this.elBtnVR.disabled = false;
    } else if (insecureLan) {
      this.elBtnVR.textContent = 'VR Butuh HTTPS';
      this.elBtnVR.disabled = false;
    } else {
      this.elBtnVR.textContent = 'VR Tidak Terdeteksi';
      this.elBtnVR.disabled = true;
    }
  }

  showToast(message, durationMs = 3600) {
    this.elToast.textContent = message;
    this.elToast.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.elToast.classList.remove('show');
    }, durationMs);
  }
}
