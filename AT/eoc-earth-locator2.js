/*
 * EOC Mode 4 — standalone Earth Locator
 * All locator-specific behavior is encapsulated in window.EarthLocator.
 * Load this classic script before mode4.js (which is an ES module).
 */
(function (global) {
    'use strict';

    const EarthLocator = {
        _initialized: false,
        _mode: 'orbit',
        _THREE: null,
        _container: null,
        _earth: null,
        _camera: null,
        _renderer: null,
        _raycaster: null,
        _pointer: null,
        _dataUrl: 'eoc-earth-locator.json',
        _data: null,
        _button: null,
        _menu: null,
        _detail: null,
        _markerGroup: null,
        _markers: [],
        _activeGroupId: null,
        _selectedLocation: null,
		_spacecraftGroup: null,
		_spacecraftObjects: [],
		_spacecraftData: null,
		_satelliteLib: null,
		_satrec: null,
		_tleEpoch: null,
		_lastPositionUpdate: 0,
		_lastTleFetch: 0,
		_inspectingSpacecraft: false,
		_onInspectSpacecraft: null,
		_onExitSpacecraftInspection: null,
		_getEarthRotationOffset: null,
		
		_activeSpacecraftId: 'hubble',

			_spacecraftCatalog:  [
			{
				id: 'iss',
				name: 'International Space Station',
				noradId: 25544,
				modelType: 'station',
				description: 'The International Space Station is a multinational orbital research laboratory operated by NASA, Roscosmos, ESA, JAXA and CSA. Continuously occupied since November 2000, it supports scientific research, technology development and long-duration human spaceflight.',
				orbitClass: 'earthOrbitObject'
			},
			{
				id: 'tiangong',
				name: 'Tiangong Space Station',
				noradId: 48274,
				modelType: 'station',
				description: 'Tiangong is China’s permanently crewed orbital space station, operated by the China Manned Space Agency. Its three main modules, Tianhe, Wentian and Mengtian, support scientific experiments, technology demonstrations and human spaceflight research.',
				orbitClass: 'earthOrbitObject'
			},
			{
				id: 'hubble',
				name: 'Hubble Space Telescope',
				noradId: 20580,
				modelType: 'hubble',
				description:
					'A joint NASA and ESA space observatory launched on 24 April 1990. Hubble observes the universe in ultraviolet, visible and near-infrared light, studying planets, stars, nebulae and distant galaxies. Its position above Earth’s atmosphere enables exceptionally sharp astronomical observations.',
				orbitClass: 'earthOrbitObject'
			},
			{
				id: 'chandra',
				name: 'Chandra X-ray Observatory',
				noradId: 25867,
				modelType: 'chandra',
				description:
					'A NASA Great Observatory launched on 23 July 1999 aboard Space Shuttle Columbia. Chandra detects X-rays from extremely hot and energetic regions of the universe, investigating black holes, neutron stars, supernova remnants and clusters of galaxies.',
				orbitClass: 'farOrbitObject',
			},
			{
				id: 'fermi',
				name: 'Fermi Gamma-ray Space Telescope',
				noradId: 33053,
				modelType: 'fermi',
				description:
					'An international NASA and U.S. Department of Energy observatory launched on 11 June 2008. Fermi surveys the universe in gamma rays, studying pulsars, gamma-ray bursts, active galaxies, supernova remnants and other extreme high-energy phenomena. It also investigates cosmic rays and the nature of dark matter.',
				orbitClass: 'earthOrbitObject'
			},
			{
				id: 'nustar',
				name: 'NuSTAR',
				noradId: 38358,
				modelType: 'nustar',
				description:
					'A NASA Small Explorer mission led by Caltech, launched on 13 June 2012. NuSTAR uses focused high-energy X-ray optics to investigate black holes, exploding stars and extreme active galaxies. Its two co-aligned telescopes are separated from their detectors by a deployable mast approximately 10 metres long.',
				orbitClass: 'earthOrbitObject'
			},
			{
				id: 'xmm-newton',
				name: 'XMM-Newton',
				noradId: 25989,
				modelType: 'xmm-newton',
				description:
					'A European Space Agency observatory launched on 10 December 1999 aboard an Ariane 5 rocket. XMM-Newton uses three X-ray telescopes alongside optical and ultraviolet instruments to study black holes, neutron stars, galaxy clusters and other energetic objects. Its highly elliptical orbit enables long uninterrupted observations.',
				orbitClass: 'farOrbitObject'
			},
			{
				id: 'ixpe',
				name: 'IXPE',
				noradId: 49954,
				modelType: 'ixpe',
				description:
					'A NASA and Italian Space Agency collaboration launched on 9 December 2021 aboard a SpaceX Falcon 9. IXPE is the first space observatory dedicated to measuring the polarization of cosmic X-rays. Its three telescopes investigate magnetic fields, geometry and physical processes around black holes, neutron stars and supernova remnants.',
				orbitClass: 'earthOrbitObject'
			},
			{
				id: 'tess',
				name: 'TESS',
				noradId: 43435,
				modelType: 'tess',
				description:'TESS (Transiting Exoplanet Survey Satellite) is a NASA space telescope launched in April 2018 to discover exoplanets by monitoring the brightness of nearby stars. It searches for periodic dips in starlight caused by planets passing in front of their host stars, known as the transit method. Its wide-field cameras survey large areas of the sky, helping identify promising planets for detailed follow-up observations by telescopes such as the James Webb Space Telescope (JWST).',
				orbitClass: 'farOrbitObject'
			}
		],

		_refreshInProgress: false,
        _groupStyles: {
            observatories_telescopes: { icon: '🔭', color: 'white' },
            space_launch_sites: { icon: '🚀', color: 'white' },
            meteor_impact_sites: { icon: '☄', color: 'white' }
        },

        init(options) {
            if (this._initialized) return this;
            if (!options || !options.THREE || !options.container ||
                !options.earth || !options.camera || !options.renderer ||
                !options.raycaster || !options.pointer) {
                console.warn('EarthLocator: required Mode 4 references were not supplied.');
                return this;
            }

            this._THREE = options.THREE;
            this._container = options.container;
            this._earth = options.earth;
            this._camera = options.camera;
            this._renderer = options.renderer;
            this._raycaster = options.raycaster;
            this._pointer = options.pointer;
            this._dataUrl = options.dataUrl || this._dataUrl;

            this._markerGroup = new this._THREE.Group();
            this._markerGroup.name = 'mode4EarthLocatorMarkers';
            this._earth.add(this._markerGroup);

            this._createUI();
            this._initialized = true;
            this._loadData();
			this._googleMapsApiKey = options.googleMapsApiKey;
			this._showStreetView = options.showStreetView;
			// AMENDMENT A2 — Inspection callbacks and Earth rotation
			this._onInspectSpacecraft = options.onInspectSpacecraft || null;
			this._onExitSpacecraftInspection =
				options.onExitSpacecraftInspection || null;
			this._getEarthRotationOffset =
				options.getEarthRotationOffset || (() => Math.PI);

			// AMENDMENT A3 — Add a separate spacecraft group
			this._spacecraftGroup = new this._THREE.Group();
			this._spacecraftGroup.name = 'mode4SpacecraftTargets';
			this._earth.add(this._spacecraftGroup);
            return this;
        },

        _createUI() {
            const style = (el, rules) => Object.assign(el.style, rules);
            const button = document.createElement('button');
            button.id = 'mode4LocatorButton';
            button.type = 'button';
            button.innerHTML = `
				<svg xmlns="http://www.w3.org/2000/svg"
					 width="24" height="24" viewBox="0 0 24 24"
					 fill="none" stroke="currentColor"
					 stroke-width="1.7" stroke-linecap="round"
					 stroke-linejoin="round" aria-hidden="true">
					<circle cx="12" cy="12" r="8"/>
					<circle cx="12" cy="12" r="2.5"/>
					<path d="M12 1.5v3 M12 19.5v3 M1.5 12h3 M19.5 12h3"/>
				</svg>
			`;
            button.title = 'Locator';
            button.setAttribute('aria-label', 'Open Earth locator');
			button.classList.add('radar-pulse');
            style(button, {
                position: 'absolute', right: '12px', top: '12px', zIndex: '30',
                width: '38px', height: '38px', borderRadius: '50%',
                border: '1px solid rgba(160,190,210,.55)', background: 'rgba(3,10,18,.88)',
                color: 'white', fontSize: '25px', lineHeight: '1', cursor: 'pointer',
                display: 'none', padding: '0', backdropFilter: 'blur(8px)'
            });

            const menu = document.createElement('div');
            menu.id = 'mode4LocatorMenu';
            style(menu, {
                position: 'absolute', right: '12px', top: '56px', zIndex: '31',
                width: 'min(270px, calc(100% - 24px))', boxSizing: 'border-box',
                display: 'none', padding: '9px', borderRadius: '10px',
                border: '1px solid rgba(140,170,190,.35)', background: 'rgba(3,9,16,.96)',
                color: '#dce6ed', font: '12px/1.4 system-ui, sans-serif',
                boxShadow: '0 8px 28px rgba(0,0,0,.35)', backdropFilter: 'blur(10px)'
            });

            const detail = document.createElement('div');
            detail.id = 'mode4LocatorDetail';
            style(detail, {
                position: 'absolute', left: '12px', bottom:'12px', top: 'auto', zIndex: '32',
                width: 'min(280px, calc(100% - 24px))', maxHeight: '42%', overflowY: 'auto',
                display: 'none', boxSizing: 'border-box', padding: '12px', borderRadius: '10px',
                border: '1px solid rgba(140,170,190,.35)', background: 'rgba(3,9,16,.96)',
                color: '#dce6ed', font: '12px/1.45 system-ui, sans-serif',
                boxShadow: '0 8px 28px rgba(0,0,0,.35)', backdropFilter: 'blur(10px)'
            });

            button.addEventListener('click', () => {
                const open = menu.style.display !== 'block';
                menu.style.display = open ? 'block' : 'none';
                button.setAttribute('aria-expanded', String(open));
                if (open) this._renderMenu();
            });

            this._container.append(button, menu, detail);
            this._button = button;
            this._menu = menu;
            this._detail = detail;
        },

        async _loadData() {
            try {
                const response = await fetch(this._dataUrl, { cache: 'no-store' });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();
                if (!data || !Array.isArray(data.groups)) throw new Error('Invalid locator data schema');
                this._data = data;
                this._renderMenu();
            } catch (error) {
                console.warn('EarthLocator: unable to load locator data.', error);
                this._menu.textContent = 'Locator data unavailable';
            }
        },

        _renderMenu() {
            if (!this._menu) return;
            this._menu.replaceChildren();
            const title = document.createElement('div');
            title.textContent = 'LOCATOR';
            Object.assign(title.style, {
                color: '#8fa6b6',
                fontSize: '10px',
                letterSpacing: '.13em',
                padding: '3px 7px 8px'
            });
            this._menu.appendChild(title);

            if (!this._data) {
                const loading = document.createElement('div');
                loading.textContent = 'Loading locations…';
                loading.style.padding = '6px 7px';
                this._menu.appendChild(loading);
                return;
            }

            this._data.groups.forEach(group => {
                const visual = this._groupStyles[group.id] || {
                    icon: '•',
                    color: '#65bce5'
                };

                const button = document.createElement('button');
                button.type = 'button';
                button.textContent =
				`${visual.icon}\u00A0  ${group.label}  (${(group.locations || []).length})`;
                button.setAttribute(
                    'aria-pressed',
                    String(group.id === this._activeGroupId)
                );

                Object.assign(button.style, {
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '9px 8px',
                    margin: '2px 0',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    border: `1px solid ${
                        group.id === this._activeGroupId
                            ? visual.color
                            : 'transparent'
                    }`,
                    background: group.id === this._activeGroupId
                        ? 'rgba(255,255,255,.07)'
                        : 'transparent',
                    color: visual.color,
                    font: 'inherit'
                });

                button.addEventListener('click', () => {
                    this.selectGroup(group.id);
                    this._menu.style.display = 'none';
                    this._button.setAttribute('aria-expanded', 'false');
                });

                this._menu.appendChild(button);
            });
			
			
            // One expandable group containing the full spacecraft catalogue.
            const observatoryGroup = document.createElement('button');
            observatoryGroup.type = 'button';
            observatoryGroup.textContent =
                `🛰️\u00A0  Spacecrafts (${this._spacecraftCatalog.length})`;
            observatoryGroup.setAttribute('aria-expanded', 'false');

            Object.assign(observatoryGroup.style, {
                display: 'block',
                width: '100%',
                textAlign: 'left',
                padding: '9px 8px',
                margin: '2px 0',
                borderRadius: '6px',
                cursor: 'pointer',
                border: '1px solid transparent',
                background: 'transparent',
                color: 'white',
                font: 'inherit'
            });

            this._menu.appendChild(observatoryGroup);

            // All catalogue entries are nested inside this group.
            const observatoryList = document.createElement('div');
            observatoryList.style.display = 'none';
            observatoryList.style.paddingLeft = '10px';
            this._menu.appendChild(observatoryList);

            observatoryGroup.addEventListener('click', () => {
                const expanded =
                    observatoryList.style.display === 'block';

                observatoryList.style.display =
                    expanded ? 'none' : 'block';

                observatoryGroup.setAttribute(
                    'aria-expanded',
                    String(!expanded)
                );
            });

            this._spacecraftCatalog.forEach(spacecraft => {
                const spacecraftButton = document.createElement('button');
                spacecraftButton.type = 'button';
                spacecraftButton.textContent = `◈  ${spacecraft.name}`;

                spacecraftButton.setAttribute('aria-pressed', String(
                    this._activeGroupId === 'spacecraft_observatories' &&
                    this._activeSpacecraftId === spacecraft.id
                ));

                Object.assign(spacecraftButton.style, {
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    padding: '8px',
                    margin: '2px 0',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    border: spacecraftButton.getAttribute('aria-pressed') === 'true'
                        ? '1px solid #65bce5'
                        : '1px solid transparent',
                    background: spacecraftButton.getAttribute('aria-pressed') === 'true'
                        ? 'rgba(101,188,229,.10)'
                        : 'transparent',
                    color: '#c5d0d9',
                    font: 'inherit'
                });

                spacecraftButton.addEventListener('click', async () => {
                    this._activeGroupId = 'spacecraft_observatories';
                    this._activeSpacecraftId = spacecraft.id;

                    this._clearMarkers();
                    this._closeDetails();

                    await this._showSpacecraft(spacecraft.id);

                    this._menu.style.display = 'none';
                    this._button.setAttribute('aria-expanded', 'false');
                    this._renderMenu();
                });

                observatoryList.appendChild(spacecraftButton);
            });

			
			const clearButton = document.createElement('button');
			clearButton.type = 'button';
			clearButton.textContent = 'Remove';

			Object.assign(clearButton.style, {
				display: 'block',
				width: '100%',
				textAlign: 'left',
				padding: '9px 8px',
				margin: '8px 0 2px',
				borderRadius: '6px',
				cursor: 'pointer',
				border: '1px solid rgba(160,190,210,.25)',
				background: 'transparent',
				color: '#c5cbd2',
				font: 'inherit'
			});

			clearButton.addEventListener('click', () => {
				this.clearMarkers();
				this._menu.style.display = 'none';
				this._button.setAttribute('aria-expanded', 'false');
			});

			this._menu.appendChild(clearButton);

            const note = document.createElement('div');
            note.textContent =
                'Select one to show their locations on earth.';
            Object.assign(note.style, {
                color: '#8796a3',
                fontSize: '10px',
                padding: '7px 7px 2px'
            });
            this._menu.appendChild(note);
        },

        _makeIconTexture(emoji, color) {
            const canvas = document.createElement('canvas');
            canvas.width = 128;
            canvas.height = 128;

            const ctx = canvas.getContext('2d');

            ctx.beginPath();
            ctx.arc(64, 64, 54, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(2,8,15,.92)';
            ctx.fill();
			ctx.filter = 'grayscale(1)';

            ctx.lineWidth = 1;
            ctx.strokeStyle = color;
            ctx.stroke();

            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = '58px "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
            ctx.fillText(emoji, 64, 66);

            const texture = new this._THREE.CanvasTexture(canvas);
            texture.colorSpace = this._THREE.SRGBColorSpace;
            return texture;
        },

        _addMarker(location, group) {
            const visual = this._groupStyles[group.id] || {
                icon: '•',
                color: '#65bce5'
            };

            const lat = Number(location.latitude) * Math.PI / 180;

            // Mode 4's existing surface picker maps longitude = atan2(x,z) - 90°.
            const lon = (Number(location.longitude) + 90) * Math.PI / 180;

            const radius = 0.222;

            const marker = new this._THREE.Sprite(
                new this._THREE.SpriteMaterial({
                    map: this._makeIconTexture(visual.icon, visual.color),
                    transparent: true,
                    depthTest: true,
                    depthWrite: false,
                    sizeAttenuation: true
                })
            );

            marker.position.set(
                radius * Math.cos(lat) * Math.sin(lon),
                radius * Math.sin(lat),
                radius * Math.cos(lat) * Math.cos(lon)
            );

            marker.scale.set(0.01, 0.01, 1);
            marker.renderOrder = 2;
            marker.userData.locatorLocation = location;
            marker.userData.locatorGroup = group;

            this._markerGroup.add(marker);
            this._markers.push(marker);
        },


		_clearMarkers() {
			// Exit inspection before disposing of the spacecraft model.
			if (this._inspectingSpacecraft) {
				this._exitSpacecraftInspection();
			}

			// Remove geographic location markers.
			for (const marker of this._markers) {
				this._markerGroup?.remove(marker);
				marker.material?.map?.dispose();
				marker.material?.dispose();
			}

			this._markers = [];

			// Remove spacecraft targets, including Hubble.
			this._clearSpacecraft();

			if (this._spacecraftGroup) {
				this._spacecraftGroup.visible = false;
			}

			this._activeGroupId = null;
			this._closeDetails();
		},


        selectGroup(groupId) {
            if (!this._data) return;

            const group = this._data.groups.find(item => item.id === groupId);
            if (!group) return;

            this._clearMarkers();
            this._activeGroupId = groupId;

            for (const location of group.locations || []) {
                const lat = Number(location.latitude);
                const lon = Number(location.longitude);

                if (
                    Number.isFinite(lat) &&
                    Number.isFinite(lon) &&
                    Math.abs(lat) <= 90 &&
                    Math.abs(lon) <= 180
                ) {
                    this._addMarker(location, group);
                }
            }

            this._renderMenu();
        },

        _showDetails(location, group) {
            this._selectedLocation = location;

            const visual = this._groupStyles[group.id] || {
                icon: '•',
                color: '#65bce5'
            };

            const panel = this._detail;
            panel.replaceChildren();

            const close = document.createElement('button');
            close.type = 'button';
            close.textContent = '×';
            close.setAttribute('aria-label', 'Close location details');

            Object.assign(close.style, {
                float: 'right',
                border: '0',
                background: 'transparent',
                color: '#dce6ed',
                fontSize: '22px',
                cursor: 'pointer'
            });

            close.addEventListener('click', () => this._closeDetails());

            const heading = document.createElement('div');
            heading.textContent =
                `${visual.icon}  ${location.name || 'Unnamed location'}`;

            Object.assign(heading.style, {
                color: visual.color,
                fontWeight: '700',
                padding: '2px 24px 7px 0'
            });

            panel.append(close, heading);

            const meta = [
                location.country,
                location.type,
                location.status
            ].filter(Boolean).join(' · ');

            if (meta) {
                const el = document.createElement('div');
                el.textContent = meta;
                Object.assign(el.style, {
                    color: '#9eabb7',
                    marginBottom: '7px',
					fontSize:'10px'
                });
                panel.appendChild(el);
            }

            const description = document.createElement('div');
            description.textContent =
                location.description || 'No description available.';
            description.style.marginBottom = '8px';
			description.style.fontSize = '10px';
            panel.appendChild(description);

            const coordinates = document.createElement('div');
            coordinates.textContent =
                `LAT ${Number(location.latitude).toFixed(4)}°  ·  ` +
                `LON ${Number(location.longitude).toFixed(4)}°`;

            Object.assign(coordinates.style, {
                color: '#65bce5',
                marginBottom: '5px'
            });
            panel.appendChild(coordinates);

            if (location.operator) {
                const operator = document.createElement('div');
                operator.textContent = `Operator: ${location.operator}`;
                operator.style.color = '#9eabb7';
				operator.style.fontSize = '10px';
                panel.appendChild(operator);
            }

            if (
                location.source &&
                location.source.url &&
                /^https:\/\//i.test(location.source.url)
            ) {
                const link = document.createElement('a');
                link.href = location.source.url;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.textContent = location.source.name || 'Source';

                Object.assign(link.style, {
                    display: 'inline-block',
                    color: visual.color,
                    marginTop: '7px',
					fontSize:'10px'
                });

                panel.appendChild(link);
            }
	
			const streetViewButton = document.createElement('button');

			streetViewButton.type = 'button';
			streetViewButton.textContent = 'Show detailed location';

			Object.assign(streetViewButton.style, {
				display: 'block',
				width: '100%',
				marginTop: '10px',
				padding: '9px 10px',
				border: '1px solid rgba(160,190,210,.4)',
				borderRadius: '6px',
				background: 'rgba(255,255,255,.04)',
				color: '#d6dce2',
				font: 'inherit',
				cursor: 'pointer',
				textAlign: 'center',
				fontSize:'11px'
			});

			const locator = this;

			streetViewButton.addEventListener('click', () => {
			const latitude = Number(location.latitude);
			const longitude = Number(location.longitude);

			if (
				!Number.isFinite(latitude) ||
				!Number.isFinite(longitude)
			) {
				return;
			}

			this._showStreetView?.(latitude, longitude);
		});

			panel.appendChild(streetViewButton);

			panel.style.display = 'block';
	
           
        },

        _closeDetails() {
            this._selectedLocation = null;

            if (this._detail) {
                this._detail.replaceChildren();
                this._detail.style.display = 'none';
            }
        },
		
		async _showSpacecraft(spacecraftId) {
		this._clearSpacecraft();

		if (!this._spacecraftGroup) return;
		this._spacecraftGroup.visible = true;

		const spacecraft = this._spacecraftCatalog.find(
			item => item.id === spacecraftId
		);

		if (!spacecraft) {
			throw new Error(`Unknown spacecraft: ${spacecraftId}`);
		}

		const status = document.createElement('div');
		
		status.textContent =
		`Loading ${spacecraft.name} orbital data and 3D model…`;

		Object.assign(status.style, {
			color: 'orange',
			padding: '5px 7px',
			fontSize: '10px'
		});

		this._menu.appendChild(status);

		try {
			if (!this._satelliteLib) {
				this._satelliteLib = await import(
					'https://cdn.jsdelivr.net/npm/satellite.js@6.0.1/+esm'
				);
			}

			const cacheKey = `eoc-tle-v1-${spacecraft.noradId}`;
			let cached = null;

			try {
				const raw = global.localStorage?.getItem(cacheKey);
				if (raw) cached = JSON.parse(raw);
			} catch (_) {
				// Storage may be unavailable.
			}

			const refreshMs = 2 * 60 * 60 * 1000;

			const cacheIsValid = cached &&
				cached.line1?.startsWith('1 ') &&
				cached.line2?.startsWith('2 ');

			let tle = cacheIsValid &&
				Date.now() - cached.fetchedAt < refreshMs
					? cached
					: null;

			let usingCachedTle = !!tle;
			let refreshError = null;

			if (!tle) {
				try {
					const controller = new AbortController();
					const timeoutId = setTimeout(
						() => controller.abort(),
						10000
					);

					let response;

					try {
						response = await fetch(
							`https://tle.ivanstanojevic.me/api/tle/${spacecraft.noradId}`,
							{
								cache: 'no-store',
								signal: controller.signal
							}
						);
					} finally {
						clearTimeout(timeoutId);
					}

					if (!response.ok) {
						throw new Error(`TLE API HTTP ${response.status}`);
					}

					const data = await response.json();

					if (
						!data.line1?.startsWith('1 ') ||
						!data.line2?.startsWith('2 ')
					) {
						throw new Error(
							'TLE API returned invalid orbital elements'
						);
					}

					tle = {
						name: data.name || spacecraft.name,
						line1: data.line1,
						line2: data.line2,
						fetchedAt: Date.now(),
						sourceUrl:
							`https://tle.ivanstanojevic.me/api/tle/${spacecraft.noradId}`
					};

					try {
						global.localStorage?.setItem(
							cacheKey,
							JSON.stringify(tle)
						);
					} catch (_) {
						// Continue without persistent caching.
					}

					usingCachedTle = false;
				} catch (error) {
					refreshError = error;

					if (!cacheIsValid) throw error;

					tle = cached;
					usingCachedTle = true;

					console.warn(
						`EarthLocator: ${spacecraft.name} refresh failed; using cached TLE.`,
						error
					);
				}
			}

			this._satrec = this._satelliteLib.twoline2satrec(
				tle.line1,
				tle.line2
			);

			this._tleLines = [tle.line1, tle.line2];
			this._lastTleFetch = Date.now();

			this._tleEpoch = this._satrec.jdsatepoch
				? new Date(
					(this._satrec.jdsatepoch - 2440587.5) * 86400000
				)
				: null;

			this._spacecraftData = {
				id: spacecraft.id,
				name: spacecraft.name,
				noradId: spacecraft.noradId,
				description: spacecraft.description,
				sourceName: 'TLE API',
				sourceUrl: tle.sourceUrl ||
					`https://tle.ivanstanojevic.me/api/tle/${spacecraft.noradId}`,
				tleName: tle.name || spacecraft.name,
				line1: tle.line1,
				line2: tle.line2,
				usingCachedTle,
				refreshError: refreshError?.message || null,
				status:
					'Orbital position propagated from public TLE; model attitude illustrative'
			};

			// Load the actual spacecraft GLB model.
			const model = await this._loadSpacecraftModel(spacecraft);
			
			console.log('GLB loaded:', {
			name: model.name,
			children: model.children.length,
			scale: model.scale,
			visible: model.visible
			});

			model.name = `${spacecraft.name} (GLB 3D model)`;
			model.userData.spacecraftTarget = this._spacecraftData;

			// Independent pulsing locator dot.
			const THREE = this._THREE;

			const locatorDot = new THREE.Mesh(
				new THREE.SphereGeometry(0.002, 8, 6),
				new THREE.MeshBasicMaterial({
					color: 0x00FF00,
					transparent: true,
					opacity: 1,
					depthTest: false,
					depthWrite: false
				})
			);

			locatorDot.position.set(0.09, 0.09, 0.025);
			locatorDot.renderOrder = 999;
			locatorDot.userData.spacecraftLocatorDot = true;

			this._spacecraftGroup.add(model);
			this._spacecraftGroup.add(locatorDot);

			this._spacecraftLocatorDot = locatorDot;
			this._spacecraftObjects = [model];

			this._updateSpacecraftPosition(new Date());
			
			if (spacecraft.orbitClass === 'farOrbitObject') {
				this._farOrbitActive = true;

				this._showFarOrbitPresentation(spacecraft, model);
				this._enterSpacecraftInspection(this._spacecraftData);
			}

			status.textContent = usingCachedTle
				? `${spacecraft.name}: using cached orbital data`
				: `${spacecraft.name}: orbital data loaded`;

			status.style.color = usingCachedTle
				? '#FFC30E'
				: '#9eabb7';

			setTimeout(() => status.remove(), 3000);
		} catch (error) {
			 status.textContent =
        `${spacecraft.name} unavailable. Check the GLB model and orbital data services.`;

		status.style.color = '#ff6b6b';

		console.warn(
			`EarthLocator: ${spacecraft.name} loading failed.`,
			error
		);
		}
	},
	
		async _loadSpacecraftModel(spacecraft) {
		const THREE = this._THREE;

		if (!this._gltfLoaderPromise) {
			this._gltfLoaderPromise = Promise.all([
				import(
					'https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/loaders/GLTFLoader.js'
				),
				import(
					'https://cdn.jsdelivr.net/npm/meshoptimizer@0.22.0/meshopt_decoder.module.js'
				),
				import(
					'https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/loaders/DRACOLoader.js'
				)
			]).then(([{ GLTFLoader }, { MeshoptDecoder }, { DRACOLoader }]) => {
				const loader = new GLTFLoader();

				// Meshopt-compressed models
				loader.setMeshoptDecoder(MeshoptDecoder);

				// Draco-compressed models
				const dracoLoader = new DRACOLoader();

				dracoLoader.setDecoderPath(
					'https://cdn.jsdelivr.net/npm/three@0.180.0/examples/jsm/libs/draco/'
				);

				loader.setDRACOLoader(dracoLoader);

				this._dracoLoader = dracoLoader;

				return loader;
			});
		}

		const loader = await this._gltfLoaderPromise;

		const modelFiles = {
			iss:'iss2.glb',
			tiangong:'tiangong.glb',
			hubble: 'hubble.glb',
			chandra: 'chandra.glb',
			fermi: 'fermi.glb',
			nustar: 'nustar.glb',
			'xmm-newton': 'xmm-newton.glb',
			ixpe: 'ixpe.glb',
			tess: 'tess.glb'
		};

		const filename =
			spacecraft.modelFile || modelFiles[spacecraft.id];

		if (!filename) {
			throw new Error(
				`No GLB model configured for ${spacecraft.name}`
			);
		}

		const modelUrl = `/3dmodels/${filename}`;

		const gltf = await new Promise((resolve, reject) => {
			loader.load(
				modelUrl,
				resolve,
				undefined,
				reject
			);
		});

		// Root group receives orbital positioning.
		const root = new THREE.Group();

		root.name = `${spacecraft.id}-spacecraft-model`;

		const visual = gltf.scene;

		visual.name = `${spacecraft.name}-GLB`;

		root.add(visual);

		// Centre the imported model around its own origin.
		visual.updateMatrixWorld(true);

		const bounds = new THREE.Box3().setFromObject(visual);

		const center = new THREE.Vector3();
		const size = new THREE.Vector3();

		bounds.getCenter(center);
		bounds.getSize(size);

		visual.position.sub(center);

		const baseSize = Math.max(
			size.x,
			size.y,
			size.z
		);

		if (!Number.isFinite(baseSize) || baseSize <= 0) {
			throw new Error(
				`Invalid GLB dimensions for ${spacecraft.name}`
			);
		}

		// Standardise model size for inspection.
		const inspectionSize = 0.065;

		root.scale.setScalar(
			inspectionSize / baseSize
		);

		root.userData.baseSize = baseSize;
		root.userData.inspectionSize = inspectionSize;
		root.userData.spacecraftTarget = this._spacecraftData;
		root.userData.attitudeIsIllustrative = true;
		root.userData.modelSource = modelUrl;

		// Disable unnecessary shadows for mobile performance.
		root.traverse(object => {
			if (!object.isMesh) return;

			object.castShadow = false;
			object.receiveShadow = false;

			if (object.material) {
				const materials = Array.isArray(object.material)
					? object.material
					: [object.material];

				materials.forEach(material => {
					material.needsUpdate = true;
				});
			}
		});

		return root;
	},
	

	// Backwards-compatible entry point for existing integrations.
	async _showHubble() {
		return this._showSpacecraft('hubble');
	},
	
				
		_updateSpacecraftDisplayScale() {
			const model = this._spacecraftObjects[0];

			if (
				!model ||
				this._inspectingSpacecraft ||
				this._farOrbitActive ||
				!this._renderer ||
				!this._camera
			) {
				return;
			}

			const rect = this._renderer.domElement.getBoundingClientRect();
			if (!rect.height) return;

			const THREE = this._THREE;
			const worldPosition = new THREE.Vector3();

			model.getWorldPosition(worldPosition);

			const distance = this._camera.position.distanceTo(worldPosition);

			const fov = this._camera.isPerspectiveCamera
				? this._camera.fov
				: 50;

			const worldUnitsPerPixel =
				(2 * distance * Math.tan(fov * Math.PI / 360)) /
				rect.height;

			const targetWorldSize = 50 * worldUnitsPerPixel;

			model.scale.setScalar(
				targetWorldSize / (model.userData.baseSize || 0.05)
			);
		},

		
		// AMENDMENT E — Propagate orbital position and convert coordinates
		
		_updateSpacecraftPosition(date) {
			if (
				!this._satrec ||
				!this._satelliteLib ||
				!this._spacecraftObjects.length
			) {
				return;
			}

			const THREE = this._THREE;

			const propagated = this._satelliteLib.propagate(
				this._satrec,
				date
			);

			const position = propagated?.position;

			if (
				!position ||
				!Number.isFinite(position.x) ||
				!Number.isFinite(position.y) ||
				!Number.isFinite(position.z)
			) {
				return;
			}

			const gmst = this._satelliteLib.gstime(date);
			const ecf = this._satelliteLib.eciToEcf(position, gmst);

			if (
				!ecf ||
				!Number.isFinite(ecf.x) ||
				!Number.isFinite(ecf.y) ||
				!Number.isFinite(ecf.z)
			) {
				return;
			}

			const earthRadiusKm = 6378.137;
			const displayRadius = 0.22;

			// Map Earth-fixed coordinates into the Three.js Earth axes.
			const local = new THREE.Vector3(
				ecf.x / earthRadiusKm * displayRadius,
				ecf.z / earthRadiusKm * displayRadius,
				-ecf.y / earthRadiusKm * displayRadius
			);



			const spacecraftObject = this._spacecraftObjects[0];

			// Always retain the actual TLE-derived position.
			this._actualSpacecraftPosition = local.clone();

			// Only update the displayed model in normal Earth-orbit mode.
			if (!this._farOrbitActive) {
				spacecraftObject.position.copy(local);
			}
			
			spacecraftObject.visible = true;
			
			// Keep the independent locator dot at the spacecraft position.
			// Keep the locator dot at the actual spacecraft position
			// only in normal Earth-orbit presentation.
			if (this._spacecraftLocatorDot) {
				if (this._farOrbitActive) {
					this._spacecraftLocatorDot.visible = false;
				} else {
					const dotScreenOffset = 30;
					const diagonalOffset = dotScreenOffset / Math.sqrt(2);

					const spacecraftScreenPos = local.clone().project(this._camera);

					spacecraftScreenPos.x +=
						diagonalOffset * 2 / this._renderer.domElement.clientWidth;

					spacecraftScreenPos.y +=
						diagonalOffset * 2 / this._renderer.domElement.clientHeight;

					spacecraftScreenPos.unproject(this._camera);

					this._spacecraftLocatorDot.position.copy(spacecraftScreenPos);
					this._spacecraftLocatorDot.visible = true;
				}
			}

			// Geodetic position and altitude from the propagated orbit.
			const geodetic = this._satelliteLib.eciToGeodetic(
				position,
				gmst
			);

			this._spacecraftData.latitude =
				geodetic.latitude * 180 / Math.PI;

			this._spacecraftData.longitude =
				geodetic.longitude * 180 / Math.PI;

			this._spacecraftData.altitudeKm = geodetic.height;
			this._spacecraftData.positionEpoch = date.toISOString();

			this._spacecraftData.tleEpoch = this._satrec.jdsatepoch
				? new Date(
					(this._satrec.jdsatepoch - 2440587.5) * 86400000
				).toISOString()
				: 'Unknown';

			// Update telemetry only while the spacecraft details are open.
			if (
				this._inspectingSpacecraft &&
				this._detail?.style.display === 'block'
			) {
				this._refreshSpacecraftTelemetry();
			}

			// Maintain the intended on-screen model size.
			// The scale helper should preserve inspection-mode scaling.
			this._updateSpacecraftDisplayScale();
		},

		
		// AMENDMENT F1 — Display spacecraft details
		_showSpacecraftDetails(spacecraft) {
		const panel = this._detail;
		panel.replaceChildren();
		
		if (this._farOrbitActive) {
			const label = document.createElement('div');

			Object.assign(label.style, {
				marginBottom: '9px',
				paddingBottom: '8px',
				borderBottom: '1px solid rgba(101,188,229,0.2)'
			});

			const title = document.createElement('div');
			title.textContent = 'HIGH-ALTITUDE SPACECRAFT';

			Object.assign(title.style, {
				color: 'gray',
				fontSize: '10px',
				fontWeight: '700',
				letterSpacing: '1.4px',
				lineHeight: '1.5'
			});

			label.append(title);
			panel.appendChild(label);
		}

		const close = document.createElement('button');
		close.type = 'button';
		close.textContent = '×';
		close.setAttribute(
			'aria-label',
			'Close spacecraft details'
		);

		Object.assign(close.style, {
			float: 'right',
			border: '0',
			background: 'transparent',
			color: 'gray',
			fontSize: '24px',
			cursor: 'pointer',
			position: 'absolute',
			top: '0px',
			right: '0px'
		});

		const heading = document.createElement('div');
		heading.textContent = `◈  ${spacecraft.name || 'Space observatory'}`;

		Object.assign(heading.style, {
			color: '#c5d0d9',
			fontWeight: '700',
			padding: '2px 24px 7px 0'
		});

		const description = document.createElement('div');
		description.textContent = `${spacecraft.description || 'Not Available'}`;

		Object.assign(description.style, {
			color: '#b5c0c9',
			marginBottom: '8px',
			font: '10px/1.4 system-ui, sans-serif'
		});

		const telemetry = document.createElement('div');
		telemetry.id = 'mode4SpacecraftTelemetry';

		Object.assign(telemetry.style, {
			color: '#65bce5',
			lineHeight: '1.7',
			marginBottom: '6px',
			fontWeight: '400'
		});

		const source = document.createElement('a');
		source.href = spacecraft.sourceUrl;
		source.target = '_blank';
		source.rel = 'noopener noreferrer';
		source.textContent =
			`Orbital data: ${spacecraft.sourceName || 'TLE provider'}`;

		Object.assign(source.style, {
			display: 'inline-block',
			color: '#c5d0d9',
			marginTop: '3px',
			font: '10px/1.4 system-ui, sans-serif'
		});
		
		const observationsButton = document.createElement('button');
			observationsButton.type = 'button';
			observationsButton.innerHTML = `
				<span></span>
				<svg viewBox="0 0 20 20" aria-hidden="true">
					<path d="M4 10h12M10 4l6 6-6 6"
						  fill="none"
						  stroke="currentColor"
						  stroke-width="1.6"
						  stroke-linecap="round"
						  stroke-linejoin="round"/>
				</svg>
			`;

		const isSpaceStation =
			['iss', 'tiangong'].includes(spacecraft.id);

			observationsButton.querySelector('span').textContent =
				spacecraft.id === 'iss'
					? 'Recent CALET CGBM Observations'
					: isSpaceStation
						? `Recent ${spacecraft.name} Activities`
						: `Recent ${spacecraft.name || 'Spacecraft'} Observations`;

			Object.assign(observationsButton.style, {
				display: 'flex',
				alignItems: 'center',
				justifyContent: 'space-between',
				gap: '10px',
				width: '100%',
				boxSizing: 'border-box',
				marginTop: '12px',
				marginBottom: '6px',
				padding: '5px 6px',
				border: '1px solid rgba(140,170,190,.35)',
				borderRadius: '7px',
				background: 'rgba(30,55,72,.45)',
				color: '#dce6ed',
				font: '11px/1.4 system-ui, sans-serif',
				textAlign: 'left',
				cursor: 'pointer'
			});

			Object.assign(observationsButton.querySelector('svg').style, {
				width: '17px',
				height: '17px',
				flexShrink: '0',
				opacity: '.8'
			});
			
		observationsButton.addEventListener('click', () => {
			this._showObservationGallery(spacecraft);
		});

		const back = document.createElement('button');
		back.type = 'button';
		back.textContent = 'Return to Earth';

		Object.assign(back.style, {
			display: 'block',
			width: '100%',
			marginTop: '6px',
			padding: '8px',
			borderRadius: '6px',
			border: '1px solid rgba(160,190,210,.25)',
			background: 'transparent',
			color: '#c5d0d9',
			cursor: 'pointer',
			font: '9px/1.4 system-ui, sans-serif'
		});

		back.addEventListener(
			'click',
			() => this._exitSpacecraftInspection()
		);
		
		// Use the exact same action path as Return to Earth.
		close.addEventListener('click', () => back.click());

		panel.append(
			close,
			heading,
			description,
			telemetry,
			source,
			observationsButton,
			back
		);

		panel.style.display = 'block';

		this._refreshSpacecraftTelemetry();
	},
	
	
	
		
	async _showObservationGallery(spacecraft) {
		const missionBySpacecraft = {
			iss: 'CALET',
			hubble: 'HST',
			swift: 'Swift',
			tess: 'TESS',
			chandra: 'Chandra',
			nustar: 'NuSTAR',
			'xmm-newton': 'XMM-Newton',
			ixpe: 'IXPE',
			fermi: 'Fermi'
		};

		const mission = missionBySpacecraft[spacecraft.id];

		let observations = [];
		let currentIndex = 0;
		let hasMore = false;
		let loading = false;
		let apiOffset = 0;
		let totalAvailable = 0;
		let selectedMediaIndex = 0;
		let mediaRenderToken = 0;
		let renderedObservation = null;

		const overlay = document.createElement('div');
		overlay.id = 'mode4ObservationsOverlay';

		Object.assign(overlay.style, {
			position: 'fixed',
			inset: '0',
			zIndex: '10000',
			display: 'flex',
			alignItems: 'center',
			justifyContent: 'center',
			padding: '16px',
			boxSizing: 'border-box',
			background: 'rgba(0,0,0,.86)',
			backdropFilter: 'blur(7px)',
			color: '#dce6ed',
			font: '12px/1.5 system-ui, sans-serif'
		});

		const panel = document.createElement('div');

		Object.assign(panel.style, {
			position: 'relative',
			width: 'min(620px, 100%)',
			maxHeight: '90%',
			overflowY: 'auto',
			padding: '16px',
			boxSizing: 'border-box',
			border: '1px solid rgba(140,170,190,.35)',
			borderRadius: '10px',
			background: 'rgba(3,9,16,.98)',
			boxShadow: '0 12px 40px rgba(0,0,0,.5)'
		});

		const close = document.createElement('button');
		close.type = 'button';
		close.textContent = '×';

		Object.assign(close.style, {
			position: 'fixed',
			top: '8px',
			right: '12px',
			border: '0',
			background: 'transparent',
			color: 'gray',
			fontSize: '32px',
			cursor: 'pointer'
		});

		close.addEventListener('click', () => overlay.remove());

		const heading = document.createElement('div');
		heading.textContent = `${spacecraft.name} OBSERVATIONS`;

		Object.assign(heading.style, {
			color: '#c5d0d9',
			fontWeight: '700',
			fontSize: '12px',
			letterSpacing: '1.2px',
			padding: '2px 30px 12px 0',
			borderBottom: '1px solid rgba(140,170,190,.2)'
		});

		const counter = document.createElement('div');

		Object.assign(counter.style, {
			color: '#8295a5',
			fontSize: '10px',
			margin: '12px 0 8px'
		});

		const imageArea = document.createElement('div');

		Object.assign(imageArea.style, {
			width: '100%',
			aspectRatio: '16 / 9',
			display: 'flex',
			alignItems: 'center',
			justifyContent: 'center',
			border: '1px solid rgba(140,170,190,.2)',
			borderRadius: '6px',
			background: 'rgba(20,35,48,.55)',
			color: '#8295a5',
			textAlign: 'center',
			overflow: 'hidden'
		});
		
		const mediaSelector = document.createElement('div');

		Object.assign(mediaSelector.style, {
				display: 'none',
				gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
				gap: '5px',
				marginTop: '8px',
				width: '100%'
		});
		

		const title = document.createElement('div');

		Object.assign(title.style, {
			color: '#dce6ed',
			fontSize: '14px',
			fontWeight: '700',
			marginTop: '14px'
		});

		const metadata = document.createElement('div');

		Object.assign(metadata.style, {
			color: '#8295a5',
			fontSize: '10px',
			lineHeight: '1.8',
			marginTop: '6px',
			whiteSpace: 'pre-line'
		});

		const description = document.createElement('div');

		Object.assign(description.style, {
			color: '#b5c0c9',
			fontSize: '11px',
			lineHeight: '1.7',
			marginTop: '12px',
			whiteSpace: 'pre-line'
		});

		const archive = document.createElement('div');

		Object.assign(archive.style, {
			color: '#8295a5',
			fontSize: '10px',
			marginTop: '12px'
		});
		
		const fitsAction = document.createElement('div');

		Object.assign(fitsAction.style, {
			display: 'none',
			marginTop: '14px'
		});

		const fitsButton = document.createElement('button');
		fitsButton.type = 'button';
		fitsButton.textContent = 'Analyze Original Scientific Image';

		Object.assign(fitsButton.style, {
			padding: '9px 14px',
			border: '1px solid rgba(140,170,190,.35)',
			borderRadius: '6px',
			background: 'rgba(30,55,72,.45)',
			color: '#dce6ed',
			font: '11px system-ui, sans-serif',
			cursor: 'pointer'
		});

		const fitsNote = document.createElement('div');
		fitsNote.textContent = 'Loads original image in FITS analyzer';

		Object.assign(fitsNote.style, {
			color: '#8295a5',
			fontSize: '10px',
			marginTop: '5px'
		});

		fitsButton.addEventListener('click', () => {
			const item = observations[currentIndex];

			if (!item?.fitsUrl) return;

			const url = `/fits-test.html?url=${encodeURIComponent(item.fitsUrl)}`;

			window.openFitsViewer(item.fitsUrl);
		});

		fitsAction.append(fitsButton, fitsNote);

		const navigation = document.createElement('div');

		Object.assign(navigation.style, {
			display: 'flex',
			justifyContent: 'space-between',
			alignItems: 'center',
			gap: '10px',
			marginTop: '16px'
		});

		const previous = document.createElement('button');
		previous.type = 'button';
		previous.textContent = '<';

		const next = document.createElement('button');
		next.type = 'button';
		next.textContent = '>';

		[previous, next].forEach(button => {
			Object.assign(button.style, {
				padding: '8px 14px',
				border: '1px solid rgba(140,170,190,.3)',
				borderRadius: '6px',
				background: 'rgba(30,55,72,.45)',
				color: '#dce6ed',
				font: '11px system-ui, sans-serif',
				cursor: 'pointer',
				position: 'fixed',
				bottom: '12.5px',
			});
		});
		
		[previous].forEach(button => {
			Object.assign(button.style, {
			left: '20px',
			});
		});

		[next].forEach(button => {
			Object.assign(button.style, {
			right: '20px',
			});
		});

		const loadMore = document.createElement('button');
		loadMore.type = 'button';
		loadMore.textContent = 'Load More';

		Object.assign(loadMore.style, {
			display: 'none',
			width: '30%',
			marginTop: '12px',
			padding: '8px',
			border: '1px solid rgba(140,170,190,.2)',
			borderRadius: '6px',
			background: 'transparent',
			color: '#8295a5',
			font: '10px system-ui, sans-serif',
			cursor: 'pointer',
			position: 'fixed',
			left: '35%',
			bottom: '15px'
		});
		
		const isValidHttpsUrl = url =>
        typeof url === 'string' && /^https:\/\//i.test(url);
		
		const isValidCALETImageUrl = url =>
			typeof url === 'string' &&
			(
				/^https:\/\//i.test(url) ||
				/^\/api\/calet-image\/[0-9]{1,20}\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.png$/i.test(url)
			);

		const getCALETMediaAssets = item => {
			if (!Array.isArray(item.media)) return [];

			const validMedia = item.media.filter(media =>
				media &&
				isValidCALETImageUrl(media.imageUrl)
			);

			const identify = media => [
				media.role,
				media.id,
				media.instrument,
				media.filename,
				media.title
			].filter(Boolean).join(' ').toUpperCase().replace(/[^A-Z0-9]/g, '');

			const findRole = role => validMedia.find(media => {
				const identity = identify(media);

				if (role === 'T90') {
					return identity.includes('T90');
				}

				if (role === 'SGM') {
					return identity.includes('SGM') && !identity.includes('T90');
				}

				return identity.includes(role);
			});

			return [
				findRole('HXM1'),
				findRole('HXM2'),
				findRole('SGM'),
				findRole('T90')
			];
		};

		const getNuSTARMediaLabel = media => {
				const instrument = String(media.instrument || '').toUpperCase();

		const rawType = String(media.type || 'image')
				.toLowerCase()
				.replace(/[_-]+/g, ' ')
				.trim();

		const type = ({
				image: 'IMAGE',
				lightcurve: 'LIGHT CURVE',
				'light curve': 'LIGHT CURVE',
				spectrum: 'SPECTRUM'
		})[rawType] || rawType.toUpperCase();

						return `${instrument} ${type}`.trim();
				};

		const renderNuSTARMedia = item => {
				let assets = Array.isArray(item.media)
						? item.media.filter(media =>
								media &&
								isValidHttpsUrl(media.imageUrl)
						)
						: [];

				// Fall back to the observation-level image if
				// no individual media assets are available.
				if (!assets.length && isValidHttpsUrl(item.imageUrl)) {
						assets = [{
								imageUrl: item.imageUrl,
								instrument: '',
								type: 'image'
						}];
				}

				mediaSelector.replaceChildren();
				mediaSelector.style.display = assets.length ? 'grid' : 'none';

				if (!assets.length) {
						mediaRenderToken++;
						imageArea.textContent = 'OBSERVATION IMAGE UNAVAILABLE';
						return;
				}

				const fallbackUrl =
						isValidHttpsUrl(item.imageUrl) &&
						!assets.some(media => media.imageUrl === item.imageUrl)
								? item.imageUrl
								: null;

				const buttons = [];

				const updateSelectedButton = index => {
						buttons.forEach((button, buttonIndex) => {
								const selected = buttonIndex === index;

								button.style.background = selected
										? 'rgba(55,105,135,.55)'
										: 'rgba(30,45,58,.45)';

								button.style.borderColor = selected
										? 'rgba(110,175,210,.8)'
										: 'rgba(140,170,190,.2)';

								button.style.color = selected
										? '#dce6ed'
										: '#8295a5';
						});
				};

				const displayAsset = (startIndex, token) => {
						const attempted = new Set();

						const tryNext = index => {
								if (token !== mediaRenderToken) return;

								// Find the next asset not yet attempted.
								let nextIndex = index % assets.length;

								while (attempted.has(nextIndex)) {
										nextIndex = (nextIndex + 1) % assets.length;

										if (attempted.size >= assets.length) {
												break;
										}
								}

								if (attempted.size >= assets.length) {
										// Try the observation-level fallback
										// only if it is a different URL.
										if (fallbackUrl) {
												const fallbackImage =
														document.createElement('img');

												fallbackImage.alt =
														item.title || item.target || 'Astronomical observation';

												Object.assign(fallbackImage.style, {
														width: '100%',
														height: '100%',
														objectFit: 'contain'
												});

												fallbackImage.onerror = () => {
														if (token !== mediaRenderToken) return;

														imageArea.textContent =
																'OBSERVATION IMAGE UNAVAILABLE';
												};

												imageArea.replaceChildren(fallbackImage);
												fallbackImage.src = fallbackUrl;
												return;
										}

										imageArea.textContent =
												'OBSERVATION IMAGE UNAVAILABLE';
										return;
								}

								attempted.add(nextIndex);

								selectedMediaIndex = nextIndex;
								updateSelectedButton(nextIndex);

								const media = assets[nextIndex];
								const image = document.createElement('img');

								image.alt =
										`${item.title || item.target || 'Astronomical observation'} — ${getNuSTARMediaLabel(media)}`;

								Object.assign(image.style, {
										width: '100%',
										height: '100%',
										objectFit: 'contain'
								});

								image.onerror = () => {
										if (token !== mediaRenderToken) return;

										console.warn(
												'NuSTAR media failed:',
												media.imageUrl
										);

										tryNext(nextIndex + 1);
								};

								image.onload = () => {
										if (token !== mediaRenderToken) return;

										console.log(
												'NuSTAR media loaded:',
												media.filename || media.imageUrl,
												image.naturalWidth,
												'px'
										);
								};

								imageArea.replaceChildren(image);
								image.src = media.imageUrl;
						};

						tryNext(startIndex);
				};

				// Build one independent button for each valid media asset.
				assets.forEach((media, index) => {
						const button = document.createElement('button');
						button.type = 'button';
						button.textContent = getNuSTARMediaLabel(media);
						button.title = media.filename || button.textContent;

						Object.assign(button.style, {
								minWidth: '0',
								padding: '6px 3px',
								border: '1px solid rgba(140,170,190,.2)',
								borderRadius: '4px',
								background: 'rgba(30,45,58,.45)',
								color: '#8295a5',
								font: '9px/1.3 system-ui, sans-serif',
								cursor: 'pointer',
								overflowWrap: 'anywhere'
						});

						button.addEventListener('click', () => {
								selectedMediaIndex = index;

								const token = ++mediaRenderToken;

								displayAsset(index, token);
						});

						buttons.push(button);
						mediaSelector.appendChild(button);
				});

				const token = ++mediaRenderToken;

				displayAsset(
						Math.min(selectedMediaIndex, assets.length - 1),
						token
				);
		};
		
		const renderIXPEMedia = item => {
				const requiredIds = ['du1', 'du2', 'du3', 'combined'];

				const assets = Array.isArray(item.media)
					? requiredIds.map(id =>
						item.media.find(media =>
							media &&
							media.id === id &&
							typeof media.imageUrl === 'string' &&
							(
								/^https:\/\//i.test(media.imageUrl) ||
								media.imageUrl.startsWith('/api/ixpe-image/')
							)
						)
					)
					: [];

				if (assets.length !== 4 || assets.some(asset => !asset)) {
					imageArea.textContent = 'IXPE OBSERVATION IMAGES UNAVAILABLE';
					return;
				}

				const gallery = document.createElement('div');

				Object.assign(gallery.style, {
					display: 'flex',
					flexDirection: 'column',
					gap: '10px',
					width: '100%',
					boxSizing: 'border-box',
					padding: '8px'
				});

				const detectorRow = document.createElement('div');

				Object.assign(detectorRow.style, {
					display: 'grid',
					gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
					gap: '8px',
					width: '100%'
				});

				const createImage = (media, label, isCombined = false) => {
					const wrapper = document.createElement('div');

					Object.assign(wrapper.style, {
						width: '100%',
						minWidth: '0',
						overflow: 'hidden',
						border: '1px solid rgba(140,170,190,.2)',
						borderRadius: '5px',
						background: 'rgba(3,9,16,.65)'
					});

					const caption = document.createElement('div');
					caption.textContent = label;

					Object.assign(caption.style, {
						color: '#8295a5',
						fontSize: isCombined ? '10px' : '9px',
						textAlign: 'center',
						padding: '4px 2px'
					});

					const image = document.createElement('img');

					image.alt =
						`${item.title || item.target || 'IXPE observation'} — ${label}`;

					Object.assign(image.style, {
						display: 'block',
						width: '100%',
						height: 'auto',
						aspectRatio: '1 / 1',
						objectFit: 'contain'
					});

					image.addEventListener('error', () => {
						image.style.display = 'none';

						const unavailable = document.createElement('div');
						unavailable.textContent = 'IMAGE UNAVAILABLE';

						Object.assign(unavailable.style, {
							color: '#ff6b6b',
							fontSize: '9px',
							textAlign: 'center',
							padding: '12px 2px'
						});

						wrapper.appendChild(unavailable);
					}, { once: true });

					image.src = media.imageUrl;

					wrapper.append(caption, image);

					return wrapper;
				};

				// Three individual detector images in the upper row.
				detectorRow.append(
					createImage(assets[0], 'DU1'),
					createImage(assets[1], 'DU2'),
					createImage(assets[2], 'DU3')
				);

				// Combined image displayed below at the full available width.
				const combined = createImage(
					assets[3],
					'COMBINED DETECTORS',
					true
				);

				combined.style.width = '100%';

				const combinedImage = combined.querySelector('img');

				Object.assign(combinedImage.style, {
					aspectRatio: 'auto',
					width: '100%',
					height: 'auto',
					objectFit: 'contain'
				});

				gallery.append(detectorRow, combined);

				imageArea.replaceChildren(gallery);

				Object.assign(imageArea.style, {
					aspectRatio: 'auto',
					height: 'auto',
					minHeight: '0',
					display: 'block',
					padding: '0'
				});
			};
			
		const renderCALETMedia = item => {
		const assets = getCALETMediaAssets(item);

		if (assets.length !== 4 || assets.some(asset => !asset)) {
			imageArea.textContent =
				'CALET CGBM REQUIRES ALL FOUR PLOTS';
			return;
		}

		const gallery = document.createElement('div');

		Object.assign(gallery.style, {
			display: 'grid',
			gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
			gap: '10px',
			width: '100%',
			boxSizing: 'border-box'
		});

		const labels = [
			'HXM1',
			'HXM2',
			'SGM',
			'SGM — BACKGROUND-SUBTRACTED T90'
		];

		assets.forEach((media, index) => {
			const wrapper = document.createElement('div');

			Object.assign(wrapper.style, {
				minWidth: '0',
				overflow: 'hidden',
				border: '1px solid rgba(140,170,190,.2)',
				borderRadius: '5px',
				background: 'rgba(3,9,16,.65)'
			});

			const caption = document.createElement('div');
			caption.textContent = labels[index];

			Object.assign(caption.style, {
				color: '#8295a5',
				fontSize: '9px',
				textAlign: 'center',
				padding: '6px 3px',
				minHeight: '24px',
				boxSizing: 'border-box'
			});

			const image = document.createElement('img');

			image.alt = `${item.title || item.observationId || 'CALET CGBM observation'} — ${labels[index]}`;
			image.loading = 'lazy';

			Object.assign(image.style, {
				display: 'block',
				width: '100%',
				height: 'auto',
				objectFit: 'contain'
			});

			image.addEventListener('error', () => {
				image.style.display = 'none';

				const unavailable = document.createElement('div');
				unavailable.textContent = 'IMAGE UNAVAILABLE';

				Object.assign(unavailable.style, {
					color: '#ff6b6b',
					fontSize: '9px',
					textAlign: 'center',
					padding: '12px 3px'
				});

				wrapper.appendChild(unavailable);
			}, { once: true });

			image.src = media.imageUrl;

			wrapper.append(caption, image);
			gallery.appendChild(wrapper);
		});

		imageArea.replaceChildren(gallery);

		Object.assign(imageArea.style, {
			aspectRatio: 'auto',
			height: 'auto',
			minHeight: '0',
			display: 'block',
			padding: '8px'
		});
	};
		

		const renderObservation = () => {
			const item = observations[currentIndex];
			
			fitsAction.style.display =
			item?.fitsUrl && /^https:\/\//i.test(item.fitsUrl)
				? 'block'
				: 'none';

			if (!item) {
				previous.disabled = true;
				next.disabled = true;
				imageArea.textContent = 'NO OBSERVATIONS AVAILABLE';
				title.textContent = '';
				metadata.textContent = '';
				description.textContent = '';
				archive.textContent = '';
				counter.textContent = 'NO OBSERVATIONS';
				return;
			}
			
			if (item !== renderedObservation) {
					renderedObservation = item;
					selectedMediaIndex = 0;
			}

			counter.textContent =
				`OBSERVATION ${currentIndex + 1} OF ${totalAvailable || observations.length}` +
				(hasMore ? ' · MORE AVAILABLE' : '');

			title.textContent = item.title || item.target || 'Untitled observation';

			const observationDate = item.observationDate
				? new Date(item.observationDate)
				: null;

			const date = observationDate &&
				!Number.isNaN(observationDate.getTime())
					? observationDate.toISOString().slice(0, 10)
					: 'Unavailable';

			metadata.textContent =
				`Target: ${item.target || 'Unknown'}\n` +
				`Date: ${date}\n` +
				`Instrument: ${item.instrument || 'Not specified'}`;


			const fermi = item.description?.fermi;
			const science = item.description?.science;

			const formatCoordinate = value =>
				value !== null &&
				value !== undefined &&
				Number.isFinite(Number(value))
					? `${Number(value).toFixed(3)}°`
					: 'Unavailable';

			const scienceDetails = science
				? [
					science.objectClass
						? `Object Class: ${science.objectClass}`
						: '',
					science.objectClassCode
						? `Object Class Code: ${science.objectClassCode}`
						: '',
					science.astrophysicalContext
						? `Astrophysical Context: ${science.astrophysicalContext}`
						: '',
					science.researchObjective &&
					science.researchObjective !== item.description?.proposal?.abstract
						? `Research Objective: ${science.researchObjective}`
						: '',
					science.notableFeatures
						? `Notable Features: ${science.notableFeatures}`
						: ''
				].filter(Boolean)
				: [];

			description.textContent = [
				item.description?.summary,
				item.description?.imageExplanation,
				item.description?.scientificContext,

				// Existing proposal information for missions that provide it.
				item.description?.proposal && [
					'PROPOSAL DETAILS',
					`Proposal ID: ${item.description.proposal.id || item.proposal_id || 'Unavailable'}`,
					`Title: ${item.description.proposal.title || 'Unavailable'}`,
					`Principal Investigator: ${item.description.proposal.principalInvestigator || item.proposal_pi || 'Unavailable'}`,
					`Proposal Type: ${item.description.proposal.proposalType || item.proposal_type || 'Unavailable'}`,
					item.description.proposal.abstract
						? `ABSTRACT:\n${item.description.proposal.abstract}`
						: ''
				].filter(Boolean).join('\n'),

				// Show scientific classification only when actual information exists.
				scienceDetails.length
					? [
						'SCIENTIFIC CLASSIFICATION',
						...scienceDetails
					].join('\n')
					: '',

				// Dedicated Fermi scientific information.
				fermi && [
					'FERMI SCIENTIFIC INFORMATION',

					`Source: ${fermi.sourceName || item.target || 'Unavailable'}`,

					`Right Ascension: ${formatCoordinate(fermi.ra)}`,
					`Declination: ${formatCoordinate(fermi.dec)}`,

					`Galactic Longitude: ${formatCoordinate(fermi.galacticLongitude)}`,
					`Galactic Latitude: ${formatCoordinate(fermi.galacticLatitude)}`,

					`Energy Band: ${fermi.fluxBand || 'Unavailable'}`,

					`Observation Start: ${fermi.startTimeUtc || 'Unavailable'}`,
					`Observation End: ${fermi.endTimeUtc || 'Unavailable'}`,

					`MET Start: ${fermi.metStart ?? 'Unavailable'} seconds`,
					`MET End: ${fermi.metEnd ?? 'Unavailable'} seconds`,

					`Light-Curve Measurements: ${
						Array.isArray(fermi.lightCurve)
							? fermi.lightCurve.length
							: 0
					}`,

					fermi.dataQuality
						? `Data Quality: ${fermi.dataQuality}`
						: '',

					fermi.retrievalDate
						? `Data Retrieved: ${fermi.retrievalDate}`
						: '',

					'PROPOSAL / ABSTRACT',
					'Not provided by the HEASARC FERMILASP monitored-source catalogue.'
				].filter(Boolean).join('\n')
			].filter(Boolean).join('\n\n');


			archive.textContent = `Archive: ${item.archive || 'Unknown'}`;

			imageArea.replaceChildren();

			// Restore the normal image container dimensions first.
			Object.assign(imageArea.style, {
				aspectRatio: '16 / 9',
				height: 'auto',
				minHeight: '0',
				display: 'flex',
				padding: '0',
				alignItems: 'center',
				justifyContent: 'center'
			});

			if (mission === 'CALET') {

				mediaSelector.style.display = 'none';
				mediaSelector.replaceChildren();

				renderCALETMedia(item);

			} else if (mission === 'IXPE') {

				mediaSelector.style.display = 'none';
				mediaSelector.replaceChildren();

				renderIXPEMedia(item);

			}else if (mission === 'NuSTAR') {
					renderNuSTARMedia(item);
			} else {
				mediaSelector.style.display = 'none';
				mediaSelector.replaceChildren();

				const image = document.createElement('img');

				const originalUrl = item.imageUrl;

				image.src = mission === 'TESS'
						? originalUrl
								.replace('raw.githubusercontent.com', 'github.com')
								.replace('/main/', '/blob/main/') + '?raw=true'
						: originalUrl;

				image.alt = item.title || item.target || 'Astronomical observation';

				console.log('Mission:', mission);
				console.log('Original image URL:', originalUrl);
				console.log('Generated image URL:', image.src);

				image.addEventListener('load', () => {
						console.log(
								'Image loaded:',
								image.naturalWidth,
								'image width'
						);
				});

				image.addEventListener('error', () => {
						console.error('Image failed:', image.src);
						imageArea.textContent = 'OBSERVATION IMAGE UNAVAILABLE';
				}, { once: true });

				Object.assign(image.style, {
						width: '100%',
						height: '100%',
						objectFit: 'contain'
				});

				imageArea.appendChild(image);
		}

			previous.disabled = currentIndex === 0;
			next.disabled = currentIndex === observations.length - 1;

			previous.style.opacity = previous.disabled ? '.35' : '1';
			next.style.opacity = next.disabled ? '.35' : '1';

			loadMore.style.display = hasMore ? 'block' : 'none';
		};

		const fetchObservations = async limit => {
			if (loading || !mission || observations.length >= 20) return;

			loading = true;
			loadMore.disabled = true;
			loadMore.textContent = 'Loading observations…';

			if (!observations.length) {
				counter.textContent = 'RETRIEVING OBSERVATIONS…';
			}

			try {
				const offset = apiOffset;

				const response = await fetch(
					`/api/observations?mission=${encodeURIComponent(mission)}` +
					`&limit=${limit}&offset=${offset}`,
					{ cache: 'no-store' }
				);

				if (!response.ok) {
					throw new Error(`Observation API HTTP ${response.status}`);
				}

				const data = await response.json();

				if (!data.ok || !Array.isArray(data.observations)) {
					throw new Error('Invalid observation API response');
				}
				
				totalAvailable = data.total || 0;
				
				// Advance by the number of records returned by the API,
				// including records that may not have a usable image.
				apiOffset = data.offset + data.count;

			const usable = data.observations.filter(item => {
        if (!item) return false;
		
		if (mission === 'CALET') {
			const assets = getCALETMediaAssets(item);

			return assets.length === 4 &&
				assets.every(Boolean);
		}

        if (mission === 'NuSTAR') {
                const hasMedia = Array.isArray(item.media) &&
                        item.media.some(media =>
                                media &&
                                typeof media.imageUrl === 'string' &&
                                /^https:\/\//i.test(media.imageUrl)
                        );

                const hasFallback = typeof item.imageUrl === 'string' &&
                        /^https:\/\//i.test(item.imageUrl);

                return hasMedia || hasFallback;
        }
		
		if (mission === 'IXPE') {
			return Array.isArray(item.media) &&
				['du1', 'du2', 'du3', 'combined'].every(id =>
					item.media.some(media =>
						media &&
						media.id === id &&
						typeof media.imageUrl === 'string' &&
						(
							/^https:\/\//i.test(media.imageUrl) ||
							media.imageUrl.startsWith('/api/ixpe-image/')
						)
					)
				);
		}

			return typeof item.imageUrl === 'string' && (
				/^https:\/\//i.test(item.imageUrl) ||
				(
					mission === 'Fermi' &&
					/^\/api\/fermi-image\/[A-Za-z0-9._-]+\.svg$/i.test(
						item.imageUrl
					)
				)
			);
});

				observations.push(...usable);

				hasMore = data.hasMore && observations.length < 20;

				if (observations.length) {
					renderObservation();
				} else {
					counter.textContent =
						`NO DISPLAYABLE OBSERVATIONS FOR ${mission}`;
					imageArea.textContent = 'OBSERVATION IMAGES UNAVAILABLE';
				}

			} catch (error) {
				console.error('Observation gallery retrieval failed:', error);

				counter.textContent =
					'UNABLE TO RETRIEVE OBSERVATIONS';

				if (!observations.length) {
					imageArea.textContent =
						'Please try again later.';
				}

			} finally {
				loading = false;
				loadMore.disabled = false;
				loadMore.textContent = 'Load More';

				if (observations.length) renderObservation();
				else loadMore.style.display = 'none';
			}
		};

		previous.addEventListener('click', () => {
			if (currentIndex > 0) {
				currentIndex--;
				renderObservation();
			}
		});

		next.addEventListener('click', () => {
			if (currentIndex < observations.length - 1) {
				currentIndex++;
				renderObservation();
			}
		});

		loadMore.addEventListener('click', () => {
			if (hasMore && !loading) {
				fetchObservations(15);
			}
		});

		navigation.append(previous, next);

		panel.append(
			close,
			heading,
			counter,
			imageArea,
			mediaSelector,
			title,
			metadata,
			description,
			archive,
			fitsAction,
			navigation,
			loadMore
		);

		overlay.appendChild(panel);
		document.body.appendChild(overlay);

		if (!mission) {
			counter.textContent = 'OBSERVATION ARCHIVE NOT YET AVAILABLE';
			imageArea.textContent =
				'Observations for this spacecraft are not yet available.';
			return;
		}

		await fetchObservations(5);
	},


		// AMENDMENT F2 — Enter spacecraft inspection mode
		_enterSpacecraftInspection(spacecraft) {
			this._inspectingSpacecraft = true;
			this._mode = 'spacecraft';

			this._button.style.display = 'none';
			this._menu.style.display = 'none';

			this._onInspectSpacecraft?.(spacecraft);

			this._showSpacecraftDetails(spacecraft);

			this._refreshSpacecraftTelemetry();
		},

		// AMENDMENT F3 — Refresh altitude, coordinates and data age

		_refreshSpacecraftTelemetry() {
			const el = document.getElementById('mode4SpacecraftTelemetry');
			const s = this._spacecraftData;

			if (!el || !s) return;

			const age = s.tleEpoch
				? Math.max(
					0,
					(Date.now() - Date.parse(s.tleEpoch)) / 3600000
				)
				: null;

			const utcTime = new Date(
				s.positionEpoch || Date.now()
			).toISOString().slice(11, 19);

			const telemetry =
				`ALT ${(s.altitudeKm ?? 0).toFixed(1)} km` +
				` · LAT ${(s.latitude ?? 0).toFixed(2)}°` +
				` · LON ${(s.longitude ?? 0).toFixed(2)}°` +
				` · Position ${utcTime} UTC` +
				`${age !== null ? ` · TLE epoch ${age.toFixed(1)} h old` : ''}`;

			ATSecurity.clear(el);

			const indicator = document.createElement('span');
			indicator.className = 'position-indicator';
			el.appendChild(indicator);

			const text = document.createElement('span');
			ATSecurity.setText(text, telemetry);
			el.appendChild(text);
		},

		
		_showFarOrbitPresentation(spacecraft, model) {
			if (!this._earth || !model) return;

			this._farOrbitActive = true;

			// Save original Earth presentation.
			this._farOrbitOriginalEarth = {
				position: this._earth.position.clone(),
				scale: this._earth.scale.clone()
			};

			// Reduce Earth size and position it to the left.
			this._earth.position.set(-1.0, 0, 0);
			this._earth.scale.setScalar(0.65/15);

			// Position and enlarge spacecraft.
			model.position.set(0.85, 0.05, 0.2);

			const isMobile = window.matchMedia('(max-width: 650px)').matches;
			const mobileScale = isMobile ? 0.75 : 1;

			model.scale.setScalar(
				(model.userData.inspectionSize / model.userData.baseSize) *
				15 * mobileScale
			);

			// Hide the normal orbital locator.
			if (this._spacecraftLocatorDot) {
				this._spacecraftLocatorDot.visible = false;
			}
		},
		
		_restoreFarOrbitPresentation() {
				if (!this._earth || !this._farOrbitOriginalEarth) return;

				this._earth.position.copy(this._farOrbitOriginalEarth.position);
				this._earth.scale.copy(this._farOrbitOriginalEarth.scale);

				this._farOrbitOriginalEarth = null;
			},
		
		// AMENDMENT G1 — Remove spacecraft and dispose of model resources
		_clearSpacecraft() {
			if (this._spacecraftGroup) {
				for (const child of [...this._spacecraftGroup.children]) {
					this._spacecraftGroup.remove(child);

					child.traverse?.(object => {
						if (object.geometry) {
							object.geometry.dispose();
						}

						if (object.material) {
							const materials = Array.isArray(object.material)
								? object.material
								: [object.material];

							materials.forEach(material => {
								if (!material) return;

								// Dispose textures used by GLB materials.
								for (const value of Object.values(material)) {
									if (value?.isTexture) {
										value.dispose();
									}
								}

								material.dispose();
							});
						}
					});
				}
			}

			// Reset spacecraft references.
			this._spacecraftObjects = [];
			this._spacecraftLocatorDot = null;

			// Reset orbital tracking.
			this._satrec = null;
			this._spacecraftData = null;


			// Reset inspection state.
			this._inspectingSpacecraft = false;
			this._farOrbitActive = false;
			this._actualSpacecraftPosition = null;
		},

		// AMENDMENT G2 — Expose inspection state and world positions to mode4.js
		isInspectingSpacecraft() {
			return this._inspectingSpacecraft;
		},

		getInspectionWorldPosition(target) {
			if (
				!this._inspectingSpacecraft ||
				!this._spacecraftObjects[0]
			) {
				return null;
			}

			this._spacecraftObjects[0].getWorldPosition(target);
			return target;
		},

		getEarthWorldPosition(target) {
			if (!this._earth) return null;

			this._earth.getWorldPosition(target);
			return target;
		},

		async _refreshSpacecraftTle() {
			const spacecraft = this._spacecraftCatalog.find(
				item => item.id === this._activeSpacecraftId
			);

			if (
				!spacecraft ||
				!this._satelliteLib ||
				!this._spacecraftObjects.length ||
				this._refreshInProgress
			) {
				return;
			}

			this._refreshInProgress = true;

			try {
				const controller = new AbortController();
				const timeoutId = setTimeout(
					() => controller.abort(),
					10000
				);

				let response;

				try {
					response = await fetch(
						`https://tle.ivanstanojevic.me/api/tle/${spacecraft.noradId}`,
						{
							cache: 'no-store',
							signal: controller.signal
						}
					);
				} finally {
					clearTimeout(timeoutId);
				}

				if (!response.ok) {
					throw new Error(`TLE API HTTP ${response.status}`);
				}

				const data = await response.json();

				if (
					!data.line1?.startsWith('1 ') ||
					!data.line2?.startsWith('2 ')
				) {
					throw new Error('TLE API returned invalid orbital elements');
				}

				this._satrec = this._satelliteLib.twoline2satrec(
					data.line1,
					data.line2
				);

				this._tleLines = [data.line1, data.line2];
				this._lastTleFetch = Date.now();

				this._spacecraftData.line1 = data.line1;
				this._spacecraftData.line2 = data.line2;
				this._spacecraftData.tleName = data.name || spacecraft.name;
				this._spacecraftData.usingCachedTle = false;
				this._spacecraftData.refreshError = null;

				try {
					global.localStorage?.setItem(
						`eoc-tle-v1-${spacecraft.noradId}`,
						JSON.stringify({
							name: data.name || spacecraft.name,
							line1: data.line1,
							line2: data.line2,
							fetchedAt: this._lastTleFetch,
							sourceUrl:
								`https://tle.ivanstanojevic.me/api/tle/${spacecraft.noradId}`
						})
					);
				} catch (_) {
					// Continue if persistent storage is unavailable.
				}

				this._updateSpacecraftPosition(new Date());
			} catch (error) {
				// Retain the last valid orbital elements.
				this._lastTleFetch = Date.now();

				if (this._spacecraftData) {
					this._spacecraftData.refreshError = error.message;
				}

				console.warn(
					`EarthLocator: ${spacecraft.name} TLE refresh failed; retaining prior data.`,
					error
				);
			} finally {
				this._refreshInProgress = false;
			}
		},

		// Preserve compatibility with existing Hubble-specific callers.
		async _refreshHubbleTle() {
			return this._refreshSpacecraftTle();
		},

		update(now) {
		if (!this._satrec || !this._spacecraftObjects.length) return;

		if (Date.now() - this._lastTleFetch > 2 * 60 * 60 * 1000) {
			this._refreshSpacecraftTle();
		}

		// Animate the spacecraft locator dot continuously.
		const pulse =
		1 + 0.2 * (0.5 + 0.5 * Math.sin(performance.now() * 0.001));
		

		this._spacecraftGroup.traverse((object) => {
			if (!object.userData.spacecraftLocatorDot) return;

			object.scale.setScalar(pulse);
			object.material.opacity = 0.6 + 0.4 * pulse;
		});

		this._spacecraftGroup.traverse((object) => {
			if (!object.userData.spacecraftLocatorDot) return;

			object.scale.setScalar(pulse);
			object.material.opacity = 0.6 + 0.4 * pulse;
		});

		// Update spacecraft position once per second.
		if (now - this._lastPositionUpdate < 1000) return;

		this._lastPositionUpdate = now;
		this._updateSpacecraftPosition(new Date());
	}		,

		// AMENDMENT G5 — Exit inspection and return to Earth focus
		_exitSpacecraftInspection() {
			this._inspectingSpacecraft = false;

			if (this._farOrbitActive) {
				this._farOrbitActive = false;
				this._restoreFarOrbitPresentation?.();
			}

			this._mode = 'earth';

			this._button.style.display = 'block';
			this._closeDetails();

			this._onExitSpacecraftInspection?.();
		},

        // Called by the existing selectEarthLocation(event) before its normal surface picker.
        // Returns true only when a locator marker consumed the click.
        
		
		handlePointerClick(event) {
			if (
				!this._initialized ||
				!['earth', 'spacecraft'].includes(this._mode)
			) {
				return false;
			}

			const rect = this._renderer.domElement.getBoundingClientRect();

			if (!rect.width || !rect.height) {
				return false;
			}

			this._pointer.x =
				((event.clientX - rect.left) / rect.width) * 2 - 1;

			this._pointer.y =
				-((event.clientY - rect.top) / rect.height) * 2 + 1;

			this._raycaster.setFromCamera(this._pointer, this._camera);

			// 1. Check spacecraft before locator markers in Earth mode.
			if (
				this._mode === 'earth' &&
				this._spacecraftObjects.length
			) {
				const spacecraftHits = this._raycaster.intersectObjects(
					this._spacecraftObjects,
					true
				);

				const spacecraftHit = spacecraftHits.find(hit => {
					let node = hit.object;

					while (
						node &&
						!node.userData?.spacecraftTarget
					) {
						node = node.parent;
					}

					return !!node;
				});

				if (spacecraftHit) {
					// Open details only when the spacecraft itself is clicked.
					this._showSpacecraftDetails(this._spacecraftData);
					this._enterSpacecraftInspection(this._spacecraftData);

					return true;
				}
			}

			// 2. Spacecraft inspection owns pointer interaction.
			// Do not select Earth markers or dismiss the inspection panel.
			// The Return to Earth control handles leaving inspection mode.
			if (this._mode === 'spacecraft') {
				return true;
			}

			// 3. Check locator markers.
			if (this._markers.length) {
				const hits = this._raycaster.intersectObjects(
					this._markers,
					false
				);

				const markerHit = hits.find(
					hit => hit.object.userData.locatorLocation
				);

				if (markerHit) {
					this._showDetails(
						markerHit.object.userData.locatorLocation,
						markerHit.object.userData.locatorGroup
					);

					return true;
				}
			}

			// 4. Clicking empty space closes an open details panel.
			this._closeDetails();

			return false;
		},


		setFocusMode(mode) {
			// Exit inspection cleanly before switching to another focus mode.
			// This invokes the camera-restoration callback.
			if (
				this._inspectingSpacecraft &&
				mode !== 'spacecraft'
			) {
				this._exitSpacecraftInspection();
			}

			this._mode = mode;

			if (!this._initialized) return;

			const inEarthFocus = mode === 'earth';
			const inSpacecraftInspection = mode === 'spacecraft';

			if (this._markerGroup) {
				this._markerGroup.visible = inEarthFocus;
			}

			if (this._spacecraftGroup) {
				this._spacecraftGroup.visible =
					inEarthFocus || inSpacecraftInspection;
			}

			this._button.style.display =
				inEarthFocus ? 'block' : 'none';

			if (!inEarthFocus) {
				this._menu.style.display = 'none';
				this._button.setAttribute('aria-expanded', 'false');

				// _exitSpacecraftInspection() already closes the panel.
				if (!this._inspectingSpacecraft) {
					this._closeDetails();
				}
			}
		},

		
		clearMarkers() {
			this._clearMarkers();
			this._selectedGroup = null;
		},

        dispose() {
            if (!this._initialized) return;

            this._clearMarkers();
            this._markerGroup.parent?.remove(this._markerGroup);

            this._button.remove();
            this._menu.remove();
            this._detail.remove();

            this._initialized = false;
            this._mode = 'orbit';
            this._data = null;
        }
    };

    global.EarthLocator = EarthLocator;
})(window);