// Astronomical Time — independent Mode 4 Holographic renderer
//
// Install by importing this file from production-simulation/app.js:
//     import './mode4-holographic.js';
//
// This module does not edit or replace mode4.js. It creates its own
// Three.js scene and its own Earth/Sun meshes, then releases that scene
// when Normal mode is selected. The original renderer remains running.

import * as THREE from
    'https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js';

import { createHologram } from './hologram.js';

import {
    createPhysicalDisplayAdapter
} from './physical-display/adapters.js';

const CONFIG = Object.freeze({
    background: 0x02050a,
    cameraFov: 42,
    cameraNear: 0.1,
    cameraFar: 100,
    earthRadius: 0.22,
    sunRadius: 1.35,
    orbitRadius: 5.2,
    orbitSegments: 128,
    earthTexture: 'bluemarble-5400.jpg',
    sunTexture: 'sunmap3.jpg',
    starCatalog: 'https://raw.githubusercontent.com/RTF22/Orrery/master/src/data/stars/hyg.json',
    starSphereRadius: 45,
    earthRotationOffset: Math.PI - THREE.MathUtils.degToRad(53.5),
    earthSiderealDaySeconds: 86164.0905,
    orbitalYearMs: 365.256363004 * 86400000,
    sunVisualRotationPeriodMs: 1200000,
    desktopPixelRatioMax: 1.0,
    mobilePixelRatioMax: 0.75,
    desktopMaxFps: 30,
    mobileMaxFps: 24
});

const HIDDEN_NORMAL_UI_IDS = [
    'mode4FocusEarth',
    'mode4BackToOrbit',
    'mode4SunInfo',
    'mode4LocationHUD',
    'mode4SatellitePreview',
    'mode4SolarViewUI',
    'mode4SolarViewBlur',
    'mode4EarthCameraControls',
    'mode4LocatorButton',
    'mode4Credits'
];

let activeController = null;
let savedHolographicView = null;
let activationPromise = null;
let deactivationPromise = null;

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function createButton(label, title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);

    Object.assign(button.style, {
        minHeight: '32px',
        padding: '6px 10px',
        border: '1px solid rgba(130,155,175,0.48)',
        borderRadius: '5px',
        background: 'rgba(2,5,10,0.88)',
        color: '#cbd6df',
        font: '11px Arial, sans-serif',
        letterSpacing: '0.04em',
        cursor: 'pointer',
        touchAction: 'manipulation'
    });

    return button;
}

function setButtonSelected(button, selected) {
    button.style.borderColor = selected
        ? '#65bce5'
        : 'rgba(130,155,175,0.48)';

    button.style.color = selected ? '#8edcff' : '#cbd6df';

    button.style.background = selected
        ? 'rgba(18,49,66,0.94)'
        : 'rgba(2,5,10,0.88)';

    button.setAttribute('aria-pressed', String(selected));
}


function createPhysicalDisplayPanel(onSelect) {
    const panel = document.createElement('div');

    panel.dataset.physicalDisplayPanel = 'true';

        Object.assign(panel.style, {
                position: 'absolute',
                top: '12px',
                left: '12px',
                zIndex: '21',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                gap: '5px',
                padding: '6px 8px',
                border: '1px solid rgba(100,150,180,0.3)',
                borderRadius: '6px',
                background: 'rgba(2,5,10,0.82)',
                backdropFilter: 'blur(8px)',
                fontFamily: 'Arial, sans-serif',
                transition: 'opacity 0.3s ease'
        });

    const buttonRow = document.createElement('div');

                Object.assign(buttonRow.style, {
                        display: 'flex',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: '4px'
                });

                const options = [
                        ['standard', 'Standard'],
                        ['pyramid', 'Pyramid'],
                        ['lightfield', 'Light-field'],
                        ['ledFan', 'LED fan']
                ];

                const buttons = new Map();

                for (const [mode, label] of options) {
                        const button = createButton(label, `Select ${label} rendition`);

                        Object.assign(button.style, {
                                minHeight: '26px',
                                minWidth: '0',
                                padding: '4px 7px',
                                fontSize: '9px',
                                letterSpacing: '0.02em',
                                whiteSpace: 'nowrap'
                        });

                        buttons.set(mode, button);
                        buttonRow.appendChild(button);

                        button.addEventListener('click', () => {
                                onSelect(mode);
                        });
                }

                panel.appendChild(buttonRow);

    function updateSelected(mode) {
        for (const [key, button] of buttons) {
            setButtonSelected(button, key === mode);
        }
    }

    updateSelected('standard');

    return {
        element: panel,
        updateSelected,
        dispose() {
            panel.remove();
            buttons.clear();
        }
    };
}


function normalizeAngle(radians) {
    const tau = Math.PI * 2;
    return ((radians % tau) + tau) % tau;
}

function julianDate(date) {
    return date.getTime() / 86400000 + 2440587.5;
}

function greenwichMeanSiderealAngle(date) {
    const d = julianDate(date) - 2451545.0;

    let degrees =
        280.460618375 + 360.9856473663 * d;

    degrees = ((degrees % 360) + 360) % 360;

    return THREE.MathUtils.degToRad(degrees);
}

function saveAndHideNormalUi(container) {
    const saved = [];

    for (const id of HIDDEN_NORMAL_UI_IDS) {
        const element = document.getElementById(id);

        if (!element || !container.contains(element)) continue;

        saved.push({
            element,
            visibility: element.style.visibility,
            pointerEvents: element.style.pointerEvents
        });

        element.style.visibility = 'hidden';
        element.style.pointerEvents = 'none';
    }

    return () => {
        for (const item of saved) {
            item.element.style.visibility = item.visibility;
            item.element.style.pointerEvents = item.pointerEvents;
        }
    };
}

function findNormalCanvas(container) {
    return Array.from(container.querySelectorAll('canvas'))
        .find(canvas =>
            canvas.dataset.mode4Holographic !== 'true'
        ) || null;
}

async function fetchOrbitalSnapshot() {
    try {
        const response = await fetch('/api/earth', {
            cache: 'no-store'
        });

        if (!response.ok) {
            throw new Error(
                `Astronomy API returned ${response.status}`
            );
        }

        const data = await response.json();
        const degrees = data?.combined?.orbitalProgressDeg;

        if (
            typeof degrees !== 'number' ||
            !Number.isFinite(degrees)
        ) {
            throw new Error(
                'combined.orbitalProgressDeg is missing or invalid'
            );
        }

        return {
            orbitAngle: normalizeAngle(
                THREE.MathUtils.degToRad(degrees)
            ),
            capturedAt: Date.now(),
            source: 'api'
        };

    } catch (error) {
        console.warn(
            'Holographic Mode: orbital snapshot unavailable; using Jan 1 reference.',
            error
        );

        return {
            orbitAngle: 0,
            capturedAt: Date.now(),
            source: 'fallback'
        };
    }
}

function makeStarMaterial() {
    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,

        vertexShader: `
            attribute float magnitude;
            attribute float colorIndex;

            varying float vBrightness;
            varying vec3 vStarColor;

            void main() {
                vec4 mvPosition =
                    modelViewMatrix * vec4(position, 1.0);

                float brightness =
                    clamp((6.0 - magnitude) / 6.0, 0.0, 1.0);

                gl_PointSize =
                    clamp(
                        1.0 + (6.0 - magnitude) * 0.65,
                        1.0,
                        5.0
                    );

                float ci = clamp(colorIndex, -0.4, 2.0);

                if (ci < 0.0) {
                    vStarColor = mix(
                        vec3(0.65,0.78,1.0),
                        vec3(0.85,0.90,1.0),
                        (ci + 0.4) / 0.4
                    );

                } else if (ci < 0.4) {
                    vStarColor = mix(
                        vec3(0.85,0.90,1.0),
                        vec3(1.0,1.0,0.92),
                        ci / 0.4
                    );

                } else if (ci < 1.0) {
                    vStarColor = mix(
                        vec3(1.0,1.0,0.92),
                        vec3(1.0,0.72,0.42),
                        (ci - 0.4) / 0.6
                    );

                } else {
                    vStarColor = mix(
                        vec3(1.0,0.72,0.42),
                        vec3(1.0,0.42,0.28),
                        (ci - 1.0) / 1.0
                    );
                }

                gl_Position = projectionMatrix * mvPosition;
                vBrightness = brightness;
            }
        `,

        fragmentShader: `
            varying float vBrightness;
            varying vec3 vStarColor;

            void main() {
                vec2 p = gl_PointCoord - vec2(0.5);

                if (length(p) > 0.5) discard;

                float intensity =
                    0.25 + vBrightness * 0.4;

                gl_FragColor =
                    vec4(vStarColor * intensity, intensity);
            }
        `
    });
}

function createHolographicScene(
    container,
    snapshot,
    viewState = null
) {
    const scene = new THREE.Scene();

    scene.background = new THREE.Color(CONFIG.background);

    const camera = new THREE.PerspectiveCamera(
        CONFIG.cameraFov,
        1,
        CONFIG.cameraNear,
        CONFIG.cameraFar
    );

    const isMobile =
        window.matchMedia('(pointer: coarse)').matches ||
        window.innerWidth <= 650;

    const maxPixelRatio = isMobile
        ? CONFIG.mobilePixelRatioMax
        : CONFIG.desktopPixelRatioMax;

    const maxFps = isMobile
        ? CONFIG.mobileMaxFps
        : CONFIG.desktopMaxFps;

    const renderer = new THREE.WebGLRenderer({
        antialias: false,
        alpha: false,
        powerPreference: 'low-power'
    });

    renderer.setPixelRatio(
        Math.min(window.devicePixelRatio || 1, maxPixelRatio)
    );

    renderer.setSize(
        container.clientWidth || 1,
        container.clientHeight || 1,
        false
    );

    renderer.domElement.dataset.mode4Holographic = 'true';

    Object.assign(renderer.domElement.style, {
        position: 'absolute',
        inset: '0',
        display: 'block',
        width: '100%',
        height: '100%',
        zIndex: '2',
        touchAction: 'none',
        outline: 'none'
    });

    container.appendChild(renderer.domElement);

    const solarSystem = new THREE.Group();
    solarSystem.name = 'holographicSolarSystem';

    scene.add(solarSystem);

    const sun = new THREE.Mesh(
        new THREE.SphereGeometry(
            CONFIG.sunRadius,
            32,
            24
        ),
        new THREE.MeshBasicMaterial({
            color: 0xffffff
        })
    );

    sun.name = 'holographicSun';

    solarSystem.add(sun);

    const sunGlow = new THREE.Mesh(
        new THREE.SphereGeometry(
            1.58,
            24,
            16
        ),
        new THREE.MeshBasicMaterial({
            color: 0xff7a00,
            transparent: true,
            opacity: 0.06,
            side: THREE.BackSide,
            depthWrite: false
        })
    );

    sun.add(sunGlow);

    const earth = new THREE.Mesh(
        new THREE.SphereGeometry(
            CONFIG.earthRadius,
            24,
            16
        ),
        new THREE.MeshStandardMaterial({
            color: 0xffffff,
            roughness: 0.9,
            metalness: 0
        })
    );

    earth.name = 'holographicEarth';
    earth.rotation.y = Math.PI;

    earth.position.set(
        Math.sin(snapshot.orbitAngle) * CONFIG.orbitRadius,
        0,
        -Math.cos(snapshot.orbitAngle) * CONFIG.orbitRadius
    );

    solarSystem.add(earth);

    const earthAtmosphere = new THREE.Mesh(
        new THREE.SphereGeometry(
            0.235,
            20,
            14
        ),
        new THREE.MeshBasicMaterial({
            color: 0x4bb7df,
            transparent: true,
            opacity: 0.12,
            side: THREE.BackSide,
            depthWrite: false
        })
    );

    earth.add(earthAtmosphere);

    const textureLoader = new THREE.TextureLoader();
    const ownedTextures = new Set();

    const loadTexture = (
        url,
        targetMaterial,
        isColor = true,
        scalar = 1
    ) => {
        textureLoader.load(
            url,
            texture => {
                if (disposed) {
                    texture.dispose();
                    return;
                }

                ownedTextures.add(texture);

                if (isColor) {
                    texture.colorSpace = THREE.SRGBColorSpace;
                }

                targetMaterial.map = texture;

                if (scalar !== 1) {
                    targetMaterial.color.setScalar(scalar);
                }

                targetMaterial.needsUpdate = true;
            },
            undefined,
            error => {
                console.warn(
                    `Holographic Mode: texture unavailable (${url}).`,
                    error
                );
            }
        );
    };

    loadTexture(CONFIG.sunTexture, sun.material, true, 1.2);
    loadTexture(CONFIG.earthTexture, earth.material, true, 1);

    const orbitPoints = [];

    for (let i = 0; i < CONFIG.orbitSegments; i++) {
        const angle =
            (i / CONFIG.orbitSegments) * Math.PI * 2;

        orbitPoints.push(
            new THREE.Vector3(
                Math.cos(angle) * CONFIG.orbitRadius,
                0,
                Math.sin(angle) * CONFIG.orbitRadius
            )
        );
    }

    const orbit = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(orbitPoints),
        new THREE.LineBasicMaterial({
            color: 0x303740,
            transparent: true,
            opacity: 0.45
        })
    );

    solarSystem.add(orbit);

    scene.add(
        new THREE.AmbientLight(0xffffff, 0.03)
    );

    const sunLight = new THREE.PointLight(
        0xffffff,
        80,
        0,
        2
    );

    sunLight.position.set(0, 0, 0);

    scene.add(sunLight);

    let stars = null;

    fetch(CONFIG.starCatalog)
        .then(response => {
            if (!response.ok) {
                throw new Error(
                    `Star catalogue HTTP ${response.status}`
                );
            }

            return response.json();
        })
        .then(data => {
            if (disposed) return;

            const records = Array.isArray(data)
                ? data
                : data?.stars;

            if (!Array.isArray(records)) {
                throw new Error(
                    'Unrecognized star catalogue format'
                );
            }

            const positions = [];
            const magnitudes = [];
            const colorIndices = [];

            for (const star of records) {
                const magnitude = Number(
                    star.mag ?? star.m
                );

                if (
                    !Number.isFinite(magnitude) ||
                    magnitude > 6
                ) {
                    continue;
                }

                const ra = THREE.MathUtils.degToRad(
                    Number(star.ra)
                );

                const dec = THREE.MathUtils.degToRad(
                    Number(star.dec)
                );

                if (
                    !Number.isFinite(ra) ||
                    !Number.isFinite(dec)
                ) {
                    continue;
                }

                positions.push(
                    CONFIG.starSphereRadius *
                        Math.cos(dec) * Math.cos(ra),

                    CONFIG.starSphereRadius *
                        Math.sin(dec),

                    -CONFIG.starSphereRadius *
                        Math.cos(dec) * Math.sin(ra)
                );

                magnitudes.push(magnitude);

                const ci = Number(star.ci);

                colorIndices.push(
                    Number.isFinite(ci) ? ci : 0.65
                );
            }

            const geometry = new THREE.BufferGeometry();

            geometry.setAttribute(
                'position',
                new THREE.Float32BufferAttribute(
                    positions,
                    3
                )
            );

            geometry.setAttribute(
                'magnitude',
                new THREE.Float32BufferAttribute(
                    magnitudes,
                    1
                )
            );

            geometry.setAttribute(
                'colorIndex',
                new THREE.Float32BufferAttribute(
                    colorIndices,
                    1
                )
            );

            stars = new THREE.Points(
                geometry,
                makeStarMaterial()
            );

            stars.name = 'holographicStarfield';

            scene.add(stars);
        })
        .catch(error => {
            console.warn(
                'Holographic Mode starfield:',
                error
            );
        });

    const hologram = createHologram(THREE, {
        earth: {
            color: 0x65dfff,
            gridColor: 0x3fc8ff,
            glowColor: 0x00aaff,
            opacity: 0.92,
            gridOpacity: 0,
            glowOpacity: 0
        },

        sun: {
            color: 0xffc078,
            gridColor: 0xffa34d,
            glowColor: 0xff6a1a,
            opacity: 0.92,
            gridOpacity: 0.34,
            glowOpacity: 0.2
        }
    });

    hologram.attachEarth(earth);
    hologram.attachSun(sun);
    hologram.setEnabled(true);

    let disposed = false;
    let rafId = 0;
    let resizeObserver = null;
    let selectedBody = null;

    let yaw = viewState?.yaw ?? 0;
    let pitch = viewState?.pitch ?? 0.48;
    let distance = viewState?.distance ?? 16;

    let targetYaw = yaw;
    let targetPitch = pitch;
    let targetDistance = distance;

    const savedTarget = Array.isArray(viewState?.target)
        ? viewState.target
        : [0, 0, 0];

    const target = new THREE.Vector3(...savedTarget);
    const desiredTarget = new THREE.Vector3(...savedTarget);



        // Holographic orbital progress display.
const progressCanvas = document.createElement('canvas');
progressCanvas.width = 2048;
progressCanvas.height = 512;

const progressContext = progressCanvas.getContext('2d');

const progressTexture = new THREE.CanvasTexture(progressCanvas);
progressTexture.colorSpace = THREE.SRGBColorSpace;
progressTexture.generateMipmaps = false;
progressTexture.minFilter = THREE.LinearFilter;
progressTexture.magFilter = THREE.LinearFilter;
progressTexture.needsUpdate = true;

const progressMaterial = new THREE.SpriteMaterial({
    map: progressTexture,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
        sizeAttenuation: false
});

const orbi