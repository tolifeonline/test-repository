const TIMEOUT = 30000;
const YEAR = 365.256363004;

async function get(url) {

    const controller = new AbortController();

    const timer = setTimeout(
        () => controller.abort(),
        TIMEOUT
    );

    try {

        const response = await fetch(url, {
            signal: controller.signal,

            headers: {
                'User-Agent':
                    'Astronomical-Time/1.0',

                'Accept':
                    '*/*'
            }
        });

        const text = await response.text();

        if (response.ok) {
            return text;
        }

        console.log(
            'HTTP ERROR:',
            response.status
        );

        console.log(
            'RESPONSE:',
            text
        );

        throw Error(
            'HTTP ' +
            response.status +
            ': ' +
            text
        );

    } catch (err) {

        if (err.name === 'AbortError') {
            throw Error('timeout');
        }

        throw err;

    } finally {

        clearTimeout(timer);
    }
}
function epoch(){let d=new Date();d.setUTCSeconds(0,0);return d.toISOString().replace('.000Z','Z')}
function vectorAngle(a,b){

    const dot =
        a.x*b.x +
        a.y*b.y +
        a.z*b.z;

    const magA =
        Math.sqrt(a.x*a.x + a.y*a.y + a.z*a.z);

    const magB =
        Math.sqrt(b.x*b.x + b.y*b.y + b.z*b.z);

    if(!magA || !magB){
        throw Error('Invalid orbital vector');
    }

    let c = dot / (magA * magB);

    // Protect against tiny floating-point errors
    c = Math.max(-1, Math.min(1, c));

    return Math.acos(c) * 180 / Math.PI;
}
function orbitalProgress(start, current) {
    // J2000 ecliptic north pole in ICRF coordinates.
    const eps = 23.43928 * Math.PI / 180;

    const n = {
        x: 0,
        y: -Math.sin(eps),
        z: Math.cos(eps)
    };

    function dot(a, b) {
        return a.x*b.x + a.y*b.y + a.z*b.z;
    }

    function cross(a, b) {
        return {
            x: a.y*b.z - a.z*b.y,
            y: a.z*b.x - a.x*b.z,
            z: a.x*b.y - a.y*b.x
        };
    }

    function project(v) {
        const d = dot(v, n);

        return {
            x: v.x - d*n.x,
            y: v.y - d*n.y,
            z: v.z - d*n.z
        };
    }

    function normalize(v) {
        const m = Math.sqrt(
            v.x*v.x +
            v.y*v.y +
            v.z*v.z
        );

        return {
            x: v.x/m,
            y: v.y/m,
            z: v.z/m
        };
    }

    const s = normalize(project(start));
    const c = normalize(project(current));

    const cr = cross(s, c);

    let angle =
        Math.atan2(
            dot(n, cr),
            dot(s, c)
        ) * 180 / Math.PI;

    if (angle < 0) {
        angle += 360;
    }

    /*
     * Earth moves counter-clockwise when viewed from
     * the north side of the ecliptic plane.
     *
     * We want orbitalProgress to increase:
     *
     * Jan → Apr → Jul → Oct → Jan
     *
     * so leave the angle in this orientation.
     */

    return angle;
}
function diff(a,b){let d=Math.abs(a-b)%360;return d>180?360-d:d}
function mean(a){let x=0,y=0;a.forEach(v=>{let r=v*Math.PI/180;x+=Math.cos(r);y+=Math.sin(r)});let p=Math.atan2(y,x)*180/Math.PI;return p<0?p+360:p}
function jplParse(s){let m=s.match(/\$\$SOE([\s\S]*?)\$\$EOE/);if(!m)throw Error('JPL: no SOE/EOE');let f=m[1].trim().split(/\r?\n/)[0].split(',').map(x=>Number(x.trim()));if(![f[0],f[2],f[3],f[4]].every(Number.isFinite))throw Error('JPL: parse error');return{jd:f[0],x:f[2],y:f[3],z:f[4]}}
function votParse(s) {
    const fields = [
        ...s.matchAll(/<vot:FIELD\b[^>]*\bID="([^"]+)"/gi)
    ].map(m => m[1]);

    const tr = s.match(/<vot:TR>([\s\S]*?)<\/vot:TR>/i);

    if (!tr || !fields.length) {
        throw Error('INPOP: invalid VOTable');
    }

    const cells = [
        ...tr[1].matchAll(/<vot:TD>([\s\S]*?)<\/vot:TD>/gi)
    ].map(m => m[1].trim());

    const row = {};

    fields.forEach((name, i) => {
        row[name] = cells[i] || '';
    });

    const out = {
        jd: Number(row.date),
        x: Number(row.px),
        y: Number(row.py),
        z: Number(row.pz)
    };

    if (![out.jd, out.x, out.y, out.z].every(Number.isFinite)) {
        throw Error('INPOP: vector parse error');
    }

    return out;
}
async function jpl(e) {
    let q = new URLSearchParams({
        format: 'text',
        COMMAND: "'399'",
        EPHEM_TYPE: "'VECTORS'",
        CENTER: "'500@10'",
        START_TIME: `'${e}'`,
        STOP_TIME: `'${new Date(Date.parse(e) + 60000).toISOString()}'`,
        STEP_SIZE: "'1 m'",
        TIME_TYPE: "'UT'",
        REF_SYSTEM: "'ICRF'",
        REF_PLANE: "'FRAME'",
        OUT_UNITS: "'AU-D'",
        VEC_TABLE: "'1'",
        VEC_CORR: "'NONE'",
        CAL_TYPE: "'GREGORIAN'",
        CSV_FORMAT: "'YES'"
    });

    const raw = await get(
        'https://ssd.jpl.nasa.gov/api/horizons.api?' + q.toString()
    );

    return jplParse(raw);
}
async function inpop(e) {
    const q = new URLSearchParams({
        '-name': 'p:earth',
        '-type': 'Planet',
        '-ep': e,
        '-step': '1m',
        '-nbd': '1',
        '-observer': '@sun',
        '-teph': '1',
        '-tcoor': '2',
        '-tscale': 'UTC',
        '-theory': 'INPOP',
        '-mime': 'votable'
    });

    const url =
        'https://ssp.imcce.fr/webservices/miriade/api/ephemcc.php?' +
        q.toString();

    console.log("INPOP URL:");
    console.log(url);

    const raw = await get(url);

    console.log("----- INPOP RAW RESPONSE -----");
    console.log(raw);
    console.log("----- END INPOP RESPONSE -----");

    return votParse(raw);
}
export async function snapshot() {

    const now = new Date();

    // January 1, 00:00:00 UTC of the current calendar year.
    const start =
        now.getUTCFullYear() +
        '-01-01T00:00:00Z';

    // Current observation epoch, rounded to the minute.
    const e = epoch();

    /*
     * Fetch January 1 and current Earth vectors
     * independently from both ephemeris sources.
     */
const r = await Promise.allSettled([
    jpl(start),
    jpl(e)
]);

let i1 = null;
let i2 = null;

try {
    i1 = await inpop(start);
    console.log('INPOP START SUCCESS:', i1);
} catch (err) {
    console.log('INPOP START FAILED:', err.message);
}

try {
    i2 = await inpop(e);
    console.log('INPOP CURRENT SUCCESS:', i2);
} catch (err) {
    console.log('INPOP CURRENT FAILED:', err.message);
}

console.log('INPOP RESULTS:', !!i1, !!i2);

    const a = {};

    // -----------------------------------------
    // JPL
    // -----------------------------------------

    if (
        r[0].status === 'fulfilled' &&
        r[1].status === 'fulfilled'
    ) {

        const s = r[0].value;
        const c = r[1].value;

        const startVector = {
            x: s.x,
            y: s.y,
            z: s.z
        };

        const currentVector = {
            x: c.x,
            y: c.y,
            z: c.z
        };

        const progress =
            orbitalProgress(
                startVector,
                currentVector
            );

        a.jpl = {
            name: 'JPL Horizons / DE440',

            startEpochJd: s.jd,
            epochJd: c.jd,

            startXAu: s.x,
            startYAu: s.y,
            startZAu: s.z,

            xAu: c.x,
            yAu: c.y,
            zAu: c.z,

            orbitalProgressDeg: progress,
            orbitalProgressPercent: progress / 3.6
        };
    }


    // -----------------------------------------
    // INPOP
    // -----------------------------------------
	
	if (i1 && i2) {

    const s = i1;
    const c = i2;

        const startVector = {
            x: s.x,
            y: s.y,
            z: s.z
        };

        const currentVector = {
            x: c.x,
            y: c.y,
            z: c.z
        };

        const progress =
            orbitalProgress(
                startVector,
                currentVector
            );

        a.inpop = {
            name: 'IMCCE Miriade / INPOP',

            startEpochJd: s.jd,
            epochJd: c.jd,

            startXAu: s.x,
            startYAu: s.y,
            startZAu: s.z,

            xAu: c.x,
            yAu: c.y,
            zAu: c.z,

            orbitalProgressDeg: progress,
            orbitalProgressPercent: progress / 3.6
        };
    }

	console.log('INPOP SOURCE OBJECT:', a.inpop);
    // -----------------------------------------
    // No source available
    // -----------------------------------------

    if (!Object.keys(a).length) {

        return {
            ok: false,

            error:
                'Both astronomical sources failed',

            errors: {
                jpl:
                    r[0].status === 'rejected'
                        ? String(
                            r[0].reason &&
                            r[0].reason.message
                        )
                        : null,

                inpop:
                    r[2].status === 'rejected'
                        ? String(
                            r[2].reason &&
                            r[2].reason.message
                        )
                        : null
            }
        };
    }


    // -----------------------------------------
    // Combine sources
    // -----------------------------------------

    const progressValues =
        Object.values(a)
            .map(x => x.orbitalProgressDeg);

    const p = mean(progressValues);

    const d =
        progressValues.length === 2
            ? diff(
                progressValues[0],
                progressValues[1]
            )
            : null;


    // -----------------------------------------
    // Return API data
    // -----------------------------------------

    return {

        ok: true,

        yearStartUtc: start,

        epochUtc: e,

        fetchedAtUtc:
            new Date().toISOString(),

        sources: a,

        combined: {

            orbitalProgressDeg: p,

            orbitalProgressPercent:
                p / 3.6,

            /*
             * Clock orientation:
             *
             * 0°   = 12 o'clock
             * 90°  = 3 o'clock
             * 180° = 6 o'clock
             * 270° = 9 o'clock
             */
            clockAngleDeg: p,

            siderealYearDays: YEAR
        },

        comparison: {

            angularDifferenceDeg: d,

            phaseDifferencePercent:
                d == null
                    ? null
                    : d / 3.6
        },

       errors: {

    jpl:
        r[0].status === 'rejected'
            ? String(r[0].reason?.message || r[0].reason)
            : r[1].status === 'rejected'
                ? String(r[1].reason?.message || r[1].reason)
                : null,

    inpop:
        !i1 || !i2
            ? 'INPOP request failed'
            : null
}

    };
	
}

