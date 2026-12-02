import './mode4-holographic.js';

let mode = 'percent',
    data = null,
    next = 0;

const $ = id => document.getElementById(id);

let introPlayed = false;
let introAnimation = null;

function days(m) {

    let n = Math.round(m);
    let d = Math.floor(n / 1440);

    n -= d * 1440;

    let h = Math.floor(n / 60);

    return `${d} days ${h} h ${n % 60} min`;
}

// ============================================================
// MODE 4 — HOLOGRAPHIC PRESENTATION INTEGRATION
// ============================================================


// ============================================================
// MODE 4 — HOLOGRAPHIC PRESENTATION CONTROLLER
// ============================================================


async function syncMode4Presentation() {

    const holographic = window.Mode4Holographic;

    if (!holographic) {
        console.error(
            'Mode4Holographic API is unavailable. Check module loading.'
        );
        return;
    }

    if (
        currentMode === 4 &&
        currentMode4Presentation === 'holographic'
    ) {
        try {
            // Show the loading spinner.
            setMode4HolographicLoading(true);

            // Allow the browser to render the spinner first.
            await new Promise(resolve =>
                requestAnimationFrame(resolve)
            );

            await holographic.activate();

        } catch (error) {

            console.error(
                'Unable to activate Mode 4 Holographic Mode:',
                error
            );

            currentMode4Presentation = 'normal';
            updateMode4PresentationButtons();

            try {
                await holographic.deactivate();
            } catch (cleanupError) {
                console.error(
                    'Holographic cleanup failed:',
                    cleanupError
                );
            }

        } finally {

            // Hide the loading spinner after success or failure.
            setMode4HolographicLoading(false);
        }

        return;
    }

    // Ensure the loader is hidden when returning to Normal.
    setMode4HolographicLoading(false);

    try {
        await holographic.deactivate();

    } catch (error) {
        console.error(
            'Unable to deactivate Holographic Mode:',
            error
        );
    }
}



function setEarthPosition(angle) {

    let r = angle * Math.PI / 180;
    let rad = 42;

    Object.assign($('earth').style, {
        left: (50 + rad * Math.sin(r)) + '%',
        top: (50 - rad * Math.cos(r)) + '%'
    });
}

function setMode3EarthPosition(angle) {

    if (!mode3Orbit || !mode3Earth) {
        return;
    }

    const rect =
        mode3Orbit.getBoundingClientRect();

    const cx =
        rect.width / 2;

    const cy =
        rect.height / 2;

    const rx =
        rect.width / 2;

    const ry =
        rect.height / 2;

    const radians =
        angle * Math.PI / 180;

    mode3Earth.style.left =
        (cx + rx * Math.sin(radians)) +
        'px';

    mode3Earth.style.top =
        (cy - ry * Math.cos(radians)) +
        'px';
}

function render() {
    if (!data) return;

    // ------------------------------------------
    // New astronomical-progress values
    // ------------------------------------------

    let p = data.combined.orbitalProgressDeg;
    let pc = data.combined.orbitalProgressPercent;

    // ------------------------------------------
    // Opening orbital animation
    // ------------------------------------------

    if (!introPlayed) {

        if (introAnimation !== null) {
            cancelAnimationFrame(introAnimation);
        }

        $('value').innerHTML =
    '<span style="color:#FFC30E">Calculating…</span>';

        setEarthPosition(0);

        let start = performance.now();
        let duration = 1000;

        function animate(now) {

            let t =
                Math.min(
                    (now - start) / duration,
                    1
                );

            // Smooth ease-in / ease-out
            let eased =
                t < 0.5
                    ? 2 * t * t
                    : 1 -
                      Math.pow(
                          -2 * t + 2,
                          2
                      ) / 2;

            setEarthPosition(
                p * eased
            );

            if (t < 1) {

                introAnimation =
                    requestAnimationFrame(
                        animate
                    );

                return;
            }

            // Exact final position
            setEarthPosition(p);

            introPlayed = true;
            introAnimation = null;

            // Render final state
            render();
        }

        introAnimation =
            requestAnimationFrame(animate);

        return;
    }

    // 0° = 12 o'clock
    // 90° = 3 o'clock
    // 180° = 6 o'clock
    // 270° = 9 o'clock

    setEarthPosition(p);

    $('earthLabel').textContent =
        pc.toFixed(3) + '%';


    // ------------------------------------------
    // Main display
    // ------------------------------------------

    if (mode === 'percent') {

        $('value').textContent =
            pc.toFixed(5) + '%';

        $('label').textContent =
            'ORBITAL PROGRESS';

        $('detail').textContent =
            `Orbital position ${p.toFixed(6)}°`;

    } else {

        // This is currently not elapsed calendar time.
        // It represents the equivalent position within
        // one sidereal orbital cycle.

        let equivalentMinutes =
            pc / 100 *
            data.combined.siderealYearDays *
            1440;

        $('value').textContent =
            days(equivalentMinutes);

        $('label').textContent =
            'ORBITAL JOURNEY TIME';

        $('detail').textContent =
            pc.toFixed(5) +
            '% of ' +
            data.combined.siderealYearDays.toFixed(6) +
            ' sidereal days';
    }


    // ------------------------------------------
    // Source values
    // ------------------------------------------

    $('jpl').textContent =
        data.sources.jpl
            ? data.sources.jpl.orbitalProgressDeg.toFixed(6) + '°'
            : 'Unavailable';

    $('inpop').textContent =
        data.sources.inpop
            ? data.sources.inpop.orbitalProgressDeg.toFixed(6) + '°'
            : 'Unavailable';


    // ------------------------------------------
    // Source difference
    // ------------------------------------------

    $('difference').textContent =
        data.comparison.angularDifferenceDeg == null
            ? 'Single source'
            : data.comparison.angularDifferenceDeg.toFixed(6) + '°';


    // ------------------------------------------
    // Epoch
    // ------------------------------------------

    $('updated').textContent =
        'Ephemeris epoch: ' + data.epochUtc;


    // ------------------------------------------
    // Refresh
    // ------------------------------------------

    next = Date.now() + 60000;


    // ------------------------------------------
    // Status
    // ------------------------------------------

    $('status').textContent =
        Object.keys(data.sources).length === 2
            ? '● Two-source cross-check active'
            : '● Single-source fallback active';
			
	updateMode3();
}


async function refresh() {

    try {

        let r = await fetch(
            '/api/earth?t=' + Date.now(),
            {
                cache: 'no-store'
            }
        );

        let d = await r.json();

        if (!r.ok || !d.ok) {
            throw Error(
                d.error || 'Update failed'
            );
        }

        data = d;

        render();

        // Update Mode 2 using the same astronomical data
        updateMode2Position(d);

    } catch (e) {

        $('status').textContent =
            'Data update failed: ' + e.message;
    }
}


// ------------------------------------------
// Mode buttons
// ------------------------------------------

document
    .querySelectorAll('button')
    .forEach(b => {

        b.onclick = () => {

            document
                .querySelectorAll('button')
                .forEach(x =>
                    x.classList.remove('on')
                );

            b.classList.add('on');

            mode = b.dataset.mode;

            render();
        };
    });


// ------------------------------------------
// Refresh countdown
// ------------------------------------------

setInterval(() => {

    $('next').textContent =
        next
            ? 'Next refresh: ' +
              Math.max(
                  0,
                  Math.ceil(
                      (next - Date.now()) / 1000
                  )
              ) +
              's'
            : '—';

}, 1000);


// ------------------------------------------
// Automatic refresh
// ------------------------------------------

setInterval(refresh, 60000);

refresh();

// ==========================================
// INFORMATION DRAWERS
// ==========================================

const topInfo =
    document.getElementById('topInfo');

const bottomInfo =
    document.getElementById('bottomInfo');

const orbit =
    document.getElementById('orbit');


topInfo
    .querySelector('.info-summary')
    .addEventListener('click', () => {

        topInfo.classList.toggle('collapsed');
        topInfo.classList.toggle('expanded');

    });


bottomInfo
    .querySelector('.bottom-summary')
    .addEventListener('click', () => {

        bottomInfo.classList.toggle('collapsed');
        bottomInfo.classList.toggle('expanded');

    });


function collapseInformation(){

    topInfo.classList.remove('expanded');
    topInfo.classList.add('collapsed');

    bottomInfo.classList.remove('expanded');
    bottomInfo.classList.add('collapsed');

}


orbit.addEventListener(
    'click',
    collapseInformation
);


orbit.addEventListener(
    'keydown',
    e => {

        if(
            e.key === 'Enter' ||
            e.key === ' '
        ){

            e.preventDefault();

            collapseInformation();

        }

    }
);


// ==========================================
// SYNOPSIS
// ==========================================

const synopsisOverlay =
    document.getElementById(
        'synopsisOverlay'
    );

const synopsisContent =
    document.getElementById(
        'synopsisContent'
    );

const openSynopsis =
    document.getElementById(
        'openSynopsis'
    );

const closeSynopsis =
    document.getElementById(
        'closeSynopsis'
    );


// ==========================================
// PUBLIC SYNOPSIS DATA
// ==========================================

const orbitalSynopsis = {

    title:
        "Earth Orbital Interpretation of Time",

    version:
        "1.0",

    purpose:
        "A visual way of representing the passage of a year by following Earth's journey around the Sun.",


    parts: [

        {
            id: "concept",

            title: "The Basic Idea",

            text:
                "We normally describe time using clocks and calendars. This visualization adds another perspective: time can also be viewed as Earth's journey through space as it travels around the Sun.",

            points: [
                "Earth is continuously moving around the Sun.",
                "As Earth travels, its position along its orbit changes.",
                "That changing position is used to represent where we are within a yearly cycle.",
                "The result is an orbital interpretation of a year rather than a conventional clock."
            ]
        },


        {
            id: "year_reference",

            title: "Where the Year Begins",

            text:
                "The visualization starts each calendar year from Earth's actual astronomical position on January 1.",

            points: [
                "January 1 at 00:00:00 UTC is used as the starting reference.",
                "Earth's astronomical position at that moment becomes the reference point.",
                "The current Earth position is then compared with that starting position.",
                "The beginning of the visualized journey is defined as 0%."
            ]
        },


        {
            id: "orbital_position",

            title: "Measuring Earth's Journey",

            text:
                "The system compares Earth's position on January 1 with its current position and determines the angular distance Earth has travelled around its orbit.",

            points: [
                "Earth's position is represented by a three-dimensional position vector.",
                "The January 1 vector is the starting reference.",
                "The current vector represents Earth's present position.",
                "Both positions are measured relative to the Sun.",
                "The directed angular movement between them provides the orbital progress."
            ]
        },


        {
            id: "three_dimensional",

            title: "Why Three Dimensions Are Used",

            text:
                "Earth's orbit is not treated simply as a flat two-dimensional circle on a screen.",

            points: [
                "The calculation uses Earth's X, Y and Z position.",
                "This avoids relying only on a two-dimensional screen projection.",
                "The positions are considered relative to a fixed orbital reference plane.",
                "This provides a more consistent representation of Earth's orbital direction."
            ]
        },


        {
            id: "two_sources",

            title: "Two Astronomical Data Sources",

            text:
                "The system obtains Earth's astronomical position from two independent ephemeris sources.",

            points: [
                "JPL Horizons / DE440",
                "IMCCE Miriade / INPOP",
                "Each source provides Earth's heliocentric position.",
                "Using two sources provides an independent cross-check."
            ]
        },


        {
            id: "cross_check",

            title: "Cross-Checking the Results",

            text:
                "The two astronomical calculations are compared to show how closely the independent sources agree.",

            points: [
                "Each source independently calculates orbital progress.",
                "The difference between the two results is displayed.",
                "A small difference indicates close agreement between the two calculations.",
                "If one source is unavailable, the other can still provide the visualization."
            ]
        },


        {
            id: "combining",

            title: "Combining the Results",

            text:
                "When both sources are available, their orbital angles are combined using a circular average.",

            points: [
                "Angles wrap around at 360 degrees.",
                "They therefore cannot always be averaged like ordinary numbers.",
                "A circular mean is used instead.",
                "The resulting angle becomes the displayed combined orbital position."
            ]
        },


        {
            id: "percentage",

            title: "From Degrees to Percentage",

            text:
                "A complete orbital cycle is represented by 360 degrees.",

            formula:
                "orbitalProgressPercent = orbitalProgressDeg / 360 × 100",

            points: [
                "0° = 0%",
                "90° = 25%",
                "180° = 50%",
                "270° = 75%",
                "360° = 100%"
            ]
        },


        {
            id: "clock",

            title: "Why It Looks Like a Clock",

            text:
                "The orbital journey is displayed on a circular clock-like face so that Earth's position can be understood at a glance.",

            points: [
                "0° is displayed at 12 o'clock.",
                "90° is displayed at 3 o'clock.",
                "180° is displayed at 6 o'clock.",
                "270° is displayed at 9 o'clock.",
                "360° returns to 12 o'clock."
            ]
        },


        {
            id: "orbital_speed",

            title: "Orbital Position Is Not Calendar Time",

            text:
                "Earth does not travel around the Sun at exactly the same speed throughout its orbit.",

            points: [
                "Earth's orbit is slightly elliptical.",
                "Earth's orbital speed therefore varies during the year.",
                "50% of the orbital angle does not necessarily correspond to 50% of elapsed calendar time.",
                "The visualization represents orbital position rather than simply elapsed calendar time."
            ]
        },


        {
            id: "not_clock",

            title: "What This Is Not",

            text:
                "The visualization does not replace a conventional clock or calendar.",

            points: [
                "It does not define civil time.",
                "It does not determine the official time of day.",
                "It does not replace UTC or local time.",
                "It provides an astronomical perspective on the yearly cycle."
            ]
        },


        {
            id: "summary",

            title: "In Simple Terms",

            text:
                "This clock-like visualization interprets the progress of a year as Earth's measured journey around the Sun, starting from Earth's astronomical position on January 1 and using independent astronomical ephemerides to determine how far Earth has travelled along its orbit."
        }

    ]

};


// ==========================================
// RENDER SYNOPSIS
// ==========================================

function renderSynopsis(){

    synopsisContent.innerHTML = '';

    orbitalSynopsis.parts.forEach(part => {

        const section =
            document.createElement('section');

        const h3 =
            document.createElement('h3');

        h3.textContent =
            part.title;

        section.appendChild(h3);


        if(part.text){

            const p =
                document.createElement('p');

            p.textContent =
                part.text;

            section.appendChild(p);

        }


        if(part.formula){

            const formula =
                document.createElement('div');

            formula.className =
                'formula';

            formula.textContent =
                part.formula;

            section.appendChild(formula);

        }


        if(part.points){

            const ul =
                document.createElement('ul');

            part.points.forEach(point => {

                const li =
                    document.createElement('li');

                li.textContent =
                    point;

                ul.appendChild(li);

            });

            section.appendChild(ul);

        }


        synopsisContent.appendChild(section);

    });

}


// ==========================================
// OPEN / CLOSE
// ==========================================

openSynopsis.addEventListener(
    'click',
    e => {

        e.stopPropagation();

        renderSynopsis();

        synopsisOverlay.classList.add('open');

        synopsisOverlay.setAttribute(
            'aria-hidden',
            'false'
        );

    }
);


closeSynopsis.addEventListener(
    'click',
    () => {

        synopsisOverlay.classList.remove(
            'open'
        );

        synopsisOverlay.setAttribute(
            'aria-hidden',
            'true'
        );

    }
);


// Click outside the panel to close.

synopsisOverlay.addEventListener(
    'click',
    e => {

        if(
            e.target === synopsisOverlay
        ){
