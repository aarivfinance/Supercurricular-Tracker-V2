// ============================================================================
// Openings scanner — every UK early-careers opportunity for the firms you watch.
// Writes data/openings.json. Runs every 3 hours on GitHub; locally: node scripts/scan.mjs
//
// Where openings come from
//   • Job systems firms use, read through their official feeds:
//       Workday (job API + sitemap), Oracle Recruiting Cloud, Greenhouse, Lever, Ashby,
//       Workable, SmartRecruiters, and any careers-site sitemap (Radancy, Phenom, SuccessFactors…)
//   • Firms' own programme pages (opened in a real browser): programme lists, "Apply" links
//     to Oleeo (tal.net) / Avature / Workday / Oracle are recognised and followed.
//   • Access programmes & courses: Sutton Trust, Springpod, Rare, upReach, Coursera (with price).
// Rules: UK only · early careers only (no experienced hires) · robots.txt is respected ·
//        human-check pages (CAPTCHAs) are never bypassed.
// Config: data/watchlist.json (firms), data/sources.json (feeds & pages), data/discovery.json (Review tab)
// ============================================================================
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const UA_STRING = 'Mozilla/5.0 (compatible; AdmissionsHomeBot/1.0; +https://aarivfinance.github.io/Supercurricular-Tracker-V2/)';
const HEADERS = { 'user-agent':UA_STRING, 'accept-language':'en-GB,en;q=0.9' };
const NOW = new Date(), NOW_ISO = NOW.toISOString(), TODAY = NOW_ISO.slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const read = async (f, d) => { try{ return JSON.parse(await readFile(f, 'utf8')); }catch(e){ return d; } };
export const idOf = (co, title, link) => (co + '|' + title + '|' + (link || '')).toLowerCase().replace(/[^a-z0-9|]+/g, '-').slice(0, 180);
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const LOG = [];
/* near-misses: openings that fail the tracker's rules (location, wording) but look aimed at school students → 'Flagged' tab */
const FLAGGED = [];
export const SCHOOLISH = /work[- ]experience|work shadow|year 1[0-3]\b|years? 1[0-3]\b|sixth[- ]form|school (students?|leavers?|pupils)|secondary school|gcse|a[- ]levels?|aged? 1[3-8]\b|1[3-6] ?[-–to]+ ?1[5-8]|students aged|pre-?university|taster|insight (day|week)/i;
function flag(co, role, link, reason, location){ if(FLAGGED.length < 400) FLAGGED.push({ company:co.company, sector:co.sector || 'Other', role, link:link || '', reason, location:location || '' }); }
function log(e){ LOG.push(e); console.log((e.ok ? '✓ ' : '✗ ') + [e.company, e.type, e.found != null ? e.found + ' found' : '', e.error || '', e.target || ''].filter(Boolean).join(' · ')); }

/* ---------------------------------------------------------------- robots.txt */
const ROBOTS = new Map();
function parseRobots(txt){
  const groups = []; let cur = null, lastAgent = false;
  for(let line of txt.split(/\r?\n/)){
    line = line.replace(/#.*/, '').trim(); if(!line) continue;
    const i = line.indexOf(':'); if(i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if(k === 'user-agent'){ if(!cur || !lastAgent){ cur = { agents:[], rules:[] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); lastAgent = true; }
    else { lastAgent = false; if(cur && (k === 'allow' || k === 'disallow') && v) cur.rules.push({ allow:k === 'allow', path:v }); }
  }
  const g = groups.find(g => g.agents.some(a => a.includes('admissionshome'))) || groups.find(g => g.agents.includes('*'));
  return g ? g.rules : [];
}
const robotsRe = p => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
export async function allowed(url){
  let u; try{ u = new URL(url); }catch(e){ return false; }
  if(!ROBOTS.has(u.origin)){
    let rules = [];
    try{
      const r = await fetch(u.origin + '/robots.txt', { headers:HEADERS, signal:AbortSignal.timeout(10000) });
      if(r.ok) rules = parseRobots(await r.text());
      else if(r.status >= 500) rules = [{ allow:false, path:'/' }];
    }catch(e){ /* unreachable robots → treat as allowed */ }
    ROBOTS.set(u.origin, rules);
  }
  const path = u.pathname + u.search; let best = null;
  for(const r of ROBOTS.get(u.origin)) if(robotsRe(r.path).test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  return !best || best.allow;
}
async function get(url, opts = {}){
  if(!(await allowed(url))) { const e = new Error('blocked by robots.txt'); e.robots = true; throw e; }
  return fetch(url, { redirect:'follow', ...opts, headers:{ ...HEADERS, ...(opts.headers || {}) }, signal:AbortSignal.timeout(opts.timeout || 25000) });
}
async function getJSON(url, opts){ const r = await get(url, opts); if(!r.ok){ const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; } return r.json(); }

/* ---------------------------------------------------------------- what counts */
export const EARLY = /\b(intern(s|ship|ships)?|spring (week|insight|programme|program|internship|into)|insight (day|week|days|programme|program|event|evening|series|scheme|internship)|early insight|work[- ]experience|placements?|graduates?|summer (analyst|associate|programme|program|school|intern)|off[- ]cycle|apprentice(ship)?s?|vacation schemes?|first[- ]year|penultimate|discovery (day|week|programme|program|event)|open (day|evening)|fellowships?|accelerator|school leavers?|sixth[- ]form|year 1[0-3]|virtual (work|experience|insight|internship|programme|program)|taster|early careers?|trainee(ship)?s?|training contract|scholarships?|pre-?university|work shadow(ing)?|boot ?camp|pathways to|exploratory|explore (program|programme)|bridge (program|programme)|future (women )?leaders|launching leaders|sophomore|freshman)\b/i;
export const EXCLUDE = /\b(senior|snr|principal|director|architect|expert|head of|lead\b|manager|vice president|vp|avp|experienced|lateral|staff (engineer|scientist)|executive|chief|recruit(er|ment (partner|coordinator|specialist|manager|lead|advisor))|graduate recruitment|mentor|coach|tutor|lecturer|professor|teacher|internal (audit|comm))\b/i;
export const isEarly = t => !!t && EARLY.test(t) && !EXCLUDE.test(t);

export function programmeOf(t){
  t = String(t || '').toLowerCase();
  if(/spring/.test(t)) return 'Spring week';
  if(/vacation scheme/.test(t)) return 'Vacation scheme';
  if(/training contract/.test(t)) return 'Training contract';
  if(/apprentice/.test(t)) return 'Apprenticeship';
  if(/virtual|online (programme|experience)/.test(t)) return 'Virtual programme';
  if(/summer school/.test(t)) return 'Summer school';
  if(/work[- ]experience|insight|discovery|first[- ]year|work shadow|taster/.test(t)) return 'Insight / work experience';
  if(/industrial placement|placement year|year[- ]long|12[- ]month|sandwich|placement/.test(t)) return 'Industrial placement';
  if(/off[- ]cycle|winter intern|autumn intern|spring intern/.test(t)) return 'Off-cycle internship';
  if(/\bintern|summer analyst|summer associate/.test(t)) return 'Summer internship';
  if(/graduate|analyst program|full[- ]time analyst|trainee/.test(t)) return 'Graduate programme';
  if(/fellowship|scholar/.test(t)) return 'Fellowship';
  if(/accelerator|incubator/.test(t)) return 'Accelerator';
  if(/open (day|evening)|\btalks?\b|webinar|masterclass|workshop|event|boot ?camp/.test(t)) return 'Event / talk';
  if(/pathways?|sixth[- ]form|year 1[0-3]|school|pre-?university|spotlight/.test(t)) return 'Pre-university programme';
  return 'Summer internship';
}
export function ageOf(text){
  const t = String(text || '').toLowerCase();
  if(/year 1[01]\b|gcse|aged? 1[45]|14-16|15-16/.test(t)) return '14-16';
  if(/year 1[23]\b|sixth[- ]form|a-?level|school students?|aged? 1[67]|16-18|16\+|pre-?university|pathways to/.test(t)) return '16-18';
  if(/school leaver|apprentice|gap year|18\+/.test(t)) return '18+';
  if(/spring|insight|first[- ]year|fresher|discovery|1st year|exploratory|sophomore|freshman|bridge program/.test(t)) return 'uni1';
  if(/graduate|final[- ]year|training contract|full[- ]time analyst/.test(t)) return 'grad';
  if(/penultimate|summer (analyst|associate|intern)|internship|\bintern\b|vacation scheme|placement|off-?cycle/.test(t)) return 'uni2';
  return '';
}
export function trackOf(o){
  if(['Online course', 'Fellowship', 'Accelerator', 'Competition'].includes(o.programme)) return 'opps';
  if(o.programme === 'Apprenticeship') return 'appr';
  if(['14-16', '16-18', '18+'].includes(o.ageGroup) || ['Pre-university programme', 'Summer school'].includes(o.programme)) return 'preuni';
  return 'uni';
}
const ROLE_TYPES = [
  ['Investment banking', /investment bank|\bibd\b|m&a|mergers|capital markets|\becm\b|\bdcm\b|leveraged finance|restructuring|corporate finance|coverage|global advisory|financial advisory/i],
  ['Markets & trading', /markets|sales|trading|trader|structuring|fixed income|equities|\bfx\b|commodit|\brates\b/i],
  ['Quant & research', /quant|quantitative|strats|research|economist/i],
  ['Private equity & VC', /private equity|venture|buyout|growth equity/i],
  ['Asset & wealth management', /asset management|wealth|private bank|investment management|portfolio|\bfund|investment solutions/i],
  ['Corporate & commercial banking', /corporate bank|commercial bank|transaction bank|treasury|lending|payments/i],
  ['Risk & compliance', /risk|compliance|control|regulat|financial crime/i],
  ['Audit, tax & accounting', /assurance|audit|\btax\b|accountan|actuar/i],
  ['Consulting & strategy', /consult|strategy|deals|transformation/i],
  ['Law', /\blaw\b|legal|solicitor|vacation scheme|training contract|barrister/i],
  ['Technology & data', /technolog|software|engineer|developer|\bit\b|cyber|cloud|\bdata\b|\bai\b|machine learning|digital|product/i],
  ['Operations', /operations|\bops\b/i],
  ['Finance, HR & business', /finance|human resources|\bhr\b|people|marketing|communications|business/i],
];
export const roleTypeOf = t => (ROLE_TYPES.find(([, re]) => re.test(t || '')) || [''])[0];

/* ---------------------------------------------------------------- UK only, with region */
const REGIONS = [
  ['London', /london|canary wharf|city of london|croydon|bromley|\bsutton\b|kingston upon thames|richmond upon thames|harrow|enfield|\bbarnet\b|ealing|hounslow|uxbridge|romford|ilford|stratford|wimbledon|woolwich|hammersmith|chiswick|brentford|teddington|twickenham|dagenham|barking|welling|bexley|purley|haringey|wembley|heathrow|hayes\b/i],
  ['South East', /reading|oxford|brighton|guildford|milton keynes|southampton|crawley|slough|maidenhead|kent|surrey|sussex|berkshire|farnborough|basingstoke/i],
  ['South West', /bristol|bath\b|exeter|plymouth|swindon|cheltenham|gloucester|bournemouth|poole|taunton|truro/i],
  ['East of England', /cambridge|norwich|ipswich|chelmsford|luton|peterborough|st albans|watford|rickmansworth|hertfordshire|hemel hempstead|stevenage|welwyn|essex|basildon|southend|colchester|south ockendon|grays\b|thurrock/i],
  ['West Midlands', /birmingham|coventry|wolverhampton|worcester|telford|shrewsbury|solihull|stoke/i],
  ['East Midlands', /nottingham|leicester|derby|northampton|lincoln/i],
  ['North West', /manchester|liverpool|chester|preston|warrington|lancaster|knutsford/i],
  ['Yorkshire', /leeds|sheffield|\byork\b|bradford|hull/i],
  ['North East', /newcastle|sunderland|durham|middlesbrough/i],
  ['Scotland', /scotland|edinburgh|glasgow|aberdeen|dundee/i],
  ['Wales', /wales|cardiff|swansea|newport/i],
  ['Northern Ireland', /northern ireland|belfast/i],
];
const UK = /united kingdom|\buk\b|england|scotland|wales|northern ireland|great britain|\bgb\b|britain/i;
const NOT_UK = /united states|\busa?\b|, ?(al|ca|ct|ma|nc|nh|nj|ny|pa|ri|tx|wa|il|ga|fl|va|md|co)\b|new york|san francisco|seattle|chicago|boston|austin|palo alto|mountain view|hong kong|singapore|tokyo|paris|frankfurt|dubai|sydney|mumbai|bangalore|bengaluru|toronto|zurich|geneva|amsterdam|dublin|madrid|milan|luxembourg|warsaw|budapest|shanghai|beijing|seoul|korea|taiwan|hsinchu|taichung|tainan|kaohsiung|sophia[- ]antipolis|grenoble|toulouse|lyon|berlin|hamburg|stuttgart|cologne|düsseldorf|dusseldorf|eindhoven|rotterdam|antwerp|barcelona|valencia|lisbon|porto|cork|galway|limerick|krakow|kraków|wroclaw|gdansk|bucharest|sofia|athens|tel aviv|israel|cyprus|limassol|malta|helsinki|gothenburg|bangkok|jakarta|kuala lumpur|manila|vietnam|auckland|nairobi|lagos|johannesburg|cape town|cairo|buenos aires|sao paulo|são paulo|los angeles|san jose|san diego|denver|atlanta|miami|dallas|houston|philadelphia|princeton|greenwich, ct|stamford|seattle|mexico|canada|india|ireland|france|germany|spain|italy|poland|switzerland|netherlands|japan|china|australia|brazil|apac|americas|middle east|riyadh|saudi|\buae\b|abu dhabi|doha|munich|stockholm|oslo|copenhagen|brussels|vienna|lisbon|prague|istanbul|juillet|janvier|septembre|octobre|mars 20|alternance|\bstage (d|[-–])|stellen|praktikum/i;
export function regionOf(loc){
  if(!loc) return null;
  const foreign = NOT_UK.test(loc);
  const l = String(loc).replace(/new york/ig, '').replace(/\b(cambridge|manchester|birmingham|durham|reading|newport|york|london)\s*,\s*(ma|nh|al|nc|pa|ri|me|on|ky|oh)\b/ig, '');
  for(const [r, re] of REGIONS) if(re.test(l)) return r;
  if(foreign && !UK.test(l)) return null;
  if(/remote/i.test(l) && UK.test(l)) return 'Remote (UK)';
  if(UK.test(l)) return 'UK (region not stated)';
  return null;
}

/* ---------------------------------------------------------------- apprenticeships */
export function levelOf(text){
  const t = String(text || '').toLowerCase();
  const m = t.match(/level\s*([2-7])\b/); if(m) return 'L' + m[1];
  if(/solicitor apprentice/.test(t)) return 'L7';
  if(/degree[- ]apprentice|degree[- ]level|\(degree\)|chartered manager|\bbsc\b|\bba \(hons\)/.test(t)) return 'L6';
  if(/higher apprentice/.test(t)) return 'L4';
  if(/advanced apprentice/.test(t)) return 'L3';
  return '';
}
const PC_AREAS = {
  // outer areas that straddle the London boundary (DA KT TW EN RM WD) go by the town name first; the postcode is the fallback
  'London':'E EC N NW SE SW W WC BR CR HA IG SM UB',
  'South East':'BN CT GU HP ME MK OX PO RG RH SL SO TN DA KT TW',
  'South West':'BA BH BS DT EX GL PL SN SP TA TQ TR',
  'East of England':'AL CB CO IP LU NR PE SG SS CM EN RM WD',
  'West Midlands':'B CV DY HR ST TF WR WS WV',
  'East Midlands':'DE DN LE LN NG NN',
  'North West':'BB BL CA CH CW FY L LA M OL PR SK WA WN',
  'Yorkshire':'BD HD HG HU HX LS S WF YO',
  'North East':'DH DL NE SR TS',
  'Scotland':'AB DD DG EH FK G HS IV KA KW KY ML PA PH TD ZE',
  'Wales':'CF LD LL NP SA SY',
  'Northern Ireland':'BT',
};
const PC_MAP = Object.fromEntries(Object.entries(PC_AREAS).flatMap(([r, a]) => a.split(' ').map(x => [x, r])));
export function postcodeRegion(pc){ const m = String(pc || '').toUpperCase().match(/^([A-Z]{1,2})\d/); return m ? (PC_MAP[m[1]] || '') : ''; }
const tidyEmployer = n => { n = String(n || '').replace(/\s+/g, ' ').trim(); if(n === n.toUpperCase() && n.length > 4) n = n.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(Uk|Llp|Plc|Nhs|Bt|Bbc|Hsbc|Kpmg|Pwc|Ey|Bdo|Rsm|Ibm|Bae|Jp)\b/g, x => x.toUpperCase()); return n.replace(/\s+(Limited|Ltd\.?|LIMITED)$/i, '').trim(); };
export const firmKey = n => String(n || '').toLowerCase().replace(/&/g, ' and ').replace(/\b(limited|ltd|plc|llp|lp|inc|group|holdings?|services|uk|europe|international|the|and|company|co)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
/* GOV.UK "Find an apprenticeship" (official vacancy service for England). Each vacancy has its own page.
   src.queries: [{ q:'levelIds=6&levelIds=7', pages:6 }, …]  — q is appended to /apprenticeships?sort=AgeAsc& */
export async function readGovApprenticeships(src){
  const base = 'https://www.findapprenticeship.service.gov.uk', seen = new Map();
  for(const qy of src.queries || []){
    for(let page = 1; page <= (qy.pages || 3); page++){
      const url = `${base}/apprenticeships?sort=AgeAsc&${qy.q}${page > 1 ? '&pageNumber=' + page : ''}`;
      let html; try{ const r = await get(url); if(!r.ok) break; html = await r.text(); }catch(e){ if(e.robots) throw e; break; }
      const hits = [...html.matchAll(/<a\b[^>]*href="(\/apprenticeship\/(?:VAC)?\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)];
      let fresh = 0;
      hits.forEach((m, i) => {
        const id = m[1]; if(seen.has(id)) return;
        const title = htmlText(m[2]); if(!title || title.length < 4) return;
        const chunk = html.slice(m.index + m[0].length, hits[i + 1] ? hits[i + 1].index : m.index + 6000);
        const lines = chunk.replace(/<(?:br|\/p|\/li|\/div|\/h\d|\/dd|\/dt|\/span|\/strong)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ').split('\n').map(x => htmlText(x)).filter(Boolean);
        const all = lines.join(' | ');
        const label = /^(start date|wage|training course|closes|closing|posted|distance|location|employer|apply|save|new|added)/i;
        const employer = tidyEmployer(lines.find(l => !label.test(l) && l.length < 90 && !/\(\s*[A-Z]{1,2}\d/.test(l) && !/\d+ (miles|available)/i.test(l)) || '');
        const pcm = all.match(/([A-Za-z][A-Za-z' .&-]{1,40}?)\s*\(([A-Z]{1,2}\d[A-Z\d]?\s*\d?[A-Z]{0,2})\)/);
        const town = pcm ? pcm[1].replace(/^.*\|\s*/, '').trim() : '', pc = pcm ? pcm[2] : '';
        const grab = re => { const x = all.match(re); return x ? x[1].trim() : ''; };
        const DATE = `(?<!\\d)(\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:\\s+20\\d\\d)?)`;
        const start = grab(new RegExp(`Start date[^|]{0,12}(?:\\|\\s*)?[^|]{0,30}?${DATE}`, 'i'));
        const closes = grab(new RegExp(`Clos(?:es|ing date|ing)[^|]{0,60}?${DATE}`, 'i'));
        const posted = grab(new RegExp(`Posted[^|]{0,20}?${DATE}`, 'i'));
        const course = grab(/Training course[\s:|]*([^|]{4,140})/i);
        const wage = grab(/Wage[\s:|]*([^|]{2,60})/i);
        const level = levelOf(course) || levelOf(all) || levelOf(title);
        let postedIso = posted ? dateFrom(posted) : '';
        if(postedIso > TODAY && !/20\d\d/.test(posted)) postedIso = (+postedIso.slice(0, 4) - 1) + postedIso.slice(4);   // 'Posted 5 October' means this year, not next
        seen.set(id, { role:title, link:base + id, company:employer || 'Employer on GOV.UK', location:town ? `${town}, England` : 'England', region:(town && REGIONS.some(([, re]) => re.test(town)) ? regionOf(town) : '') || postcodeRegion(pc) || 'UK (region not stated)',
          programme:'Apprenticeship', level, start:start ? dateFrom(start) : '', wage, course, live:'open', exact:true,
          deadline:closes ? dateFrom(closes) : '', postedAt:postedIso && postedIso > TODAY ? '' : postedIso,
          ageGroup:/^L[2-3]$/.test(level) ? '16-18' : '18+',
          notes:[course && `Training course: ${course}.`].filter(Boolean) });
        fresh++;
      });
      if(!hits.length || !fresh) break;
      await sleep(450);
    }
  }
  return [...seen.values()];
}

/* ---------------------------------------------------------------- details: deadlines, status, visa, notes */
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MI = { jan:0, feb:1, mar:2, apr:3, may:4, jun:5, jul:6, aug:7, sep:8, oct:9, nov:10, dec:11 };
function dateFrom(s){
  const d = String(s).match(new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})\\s*,?\\s*(20\\d\\d)?`, 'i')); if(!d) return '';
  let y = d[3] ? +d[3] : NOW.getUTCFullYear();
  const dt = new Date(Date.UTC(y, MI[d[2].slice(0, 3).toLowerCase()], +d[1]));
  if(!d[3] && dt < NOW) dt.setUTCFullYear(y + 1);
  return dt.toISOString().slice(0, 10);
}
export function deadlineIn(text){
  const m = String(text).match(new RegExp(`(?:deadline|close[sd]?|closing|apply by|applications? (?:close|due)|submit (?:by|before))[^.]{0,60}?(\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\s*,?\\s*(?:20\\d\\d)?)`, 'i'));
  return m ? dateFrom(m[1]) : '';
}
export function opensIn(text){
  const m = String(text).match(new RegExp(`(?:applications? (?:will )?(?:re)?open|opens? (?:on|in)?)[^.]{0,40}?(\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\s*,?\\s*(?:20\\d\\d)?)`, 'i'));
  const d = m ? dateFrom(m[1]) : ''; return d && d > TODAY ? d : '';
}
export function statusIn(text){
  if(/applications? (?:are |is )?(?:now )?closed|(?:has|have) (?:now )?closed|no longer accepting|closed for (?:this|20)|currently closed|not currently open|register (?:your )?interest|applications? will (?:re)?open/i.test(text)) return 'closed';
  if(/apply now|applications? (?:are |is )?(?:now )?open|now accepting|open for applications|submit your application|start (?:your )?application/i.test(text)) return 'open';
  return 'check';
}
const NOTE_RE = /(only (?:apply|submit)|apply (?:for|to) (?:one|a maximum|up to)|up to (?:one|two|three|\d) (?:applications?|programmes?|roles?)|one application|applications? (?:limit|per)|maximum of \w+ applications?|(?:visa|sponsor)|right to work|rolling basis|reviewed on a rolling|as early as possible|early application|penultimate[- ]year|first[- ]year (?:students|undergrad)|final[- ]year|year 12|year 13|aged? \d\d|minimum|2:1|ucas points|gcse|a-?levels?|eligib|free (?:of charge|to (?:attend|apply))|travel (?:costs|expenses)|paid|bursary|salary|£\d)/i;
export function notesFrom(text){
  const out = [];
  for(const s of String(text || '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)){
    const t = s.trim();
    if(t.length > 25 && t.length < 280 && NOTE_RE.test(t) && !out.some(o => o.slice(0, 60) === t.slice(0, 60))) out.push(t);
    if(out.length >= 4) break;
  }
  return out;
}
export function visaFrom(text){
  const t = String(text || '');
  if(/(?:not|unable to|cannot|can't|won't|do not|does not)\s+(?:be able to\s+)?(?:offer|provide|support|sponsor)[^.]{0,50}(?:visa|sponsor)|no visa sponsorship|sponsorship (?:is )?not (?:available|offered)/i.test(t)) return 'No visa sponsorship';
  if(/visa sponsorship (?:is |may be )?(?:available|provided|offered)|(?:we|will|can) (?:can |will |may )?(?:offer |provide )?(?:visa )?sponsor(?:ship)?\b/i.test(t)) return 'Visa sponsorship';
  return '';
}
const htmlText = h => String(h || '').replace(/&pound;/g, '£').replace(/&euro;/g, '€').replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16))).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/li>|<\/h\d>/gi, '. ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').replace(/([.!?])\s*(?:\.\s*)+/g, '$1 ').replace(/(^|\s)\.\s/g, '$1').trim();
export const deslug = s => decodeURIComponent(String(s || '')).replace(/^XMLNAME-/i, '').replace(/---/g, ' – ').replace(/--/g, ' ').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b([a-z])/g, (m, c, i, str) => (i === 0 || str[i - 1] === ' ') ? c.toUpperCase() : c);
function detailsOf(text){ return { notes:notesFrom(text), visa:visaFrom(text), deadline:deadlineIn(text), opens:opensIn(text) }; }

/* ---------------------------------------------------------------- job-system readers */
const TERMS = ['intern', 'internship', 'spring', 'insight', 'graduate', 'placement', 'work experience', 'apprentice', 'off-cycle', 'summer analyst', '2027'];

async function readGreenhouse(board){
  for(const host of ['boards-api.greenhouse.io', 'boards-api.eu.greenhouse.io']){
    let d; try{ d = await getJSON(`https://${host}/v1/boards/${board}/jobs`); }catch(e){ continue; }
    return (d.jobs || []).map(j => ({ role:j.title, location:j.location?.name || '', link:j.absolute_url, postedAt:(j.first_published || j.updated_at || '').slice(0, 10),
      detail:async () => { const x = await getJSON(`https://${host}/v1/boards/${board}/jobs/${j.id}`); return htmlText(x.content?.replace(/&lt;/g, '<').replace(/&gt;/g, '>')); } }));
  }
  return null;
}
async function readLever(board){
  for(const host of ['api.lever.co', 'api.eu.lever.co']){
    let d; try{ d = await getJSON(`https://${host}/v0/postings/${board}?mode=json`); }catch(e){ continue; }
    if(!Array.isArray(d)) continue;
    return d.map(j => ({ role:j.text, location:[j.categories?.location, ...(j.categories?.allLocations || [])].filter(Boolean).join(', '), link:j.hostedUrl,
      postedAt:j.createdAt ? new Date(j.createdAt).toISOString().slice(0, 10) : '', text:htmlText((j.descriptionPlain || j.description || '') + ' ' + (j.additionalPlain || '')) }));
  }
  return null;
}
async function readAshby(board){
  let d; try{ d = await getJSON(`https://api.ashbyhq.com/posting-api/job-board/${board}`); }catch(e){ return null; }
  return (d.jobs || []).map(j => ({ role:j.title, location:[j.location, ...(j.secondaryLocations || []).map(x => x.location)].filter(Boolean).join(', '), link:j.jobUrl, postedAt:(j.publishedAt || '').slice(0, 10), text:htmlText(j.descriptionHtml || j.descriptionPlain || '') }));
}
async function readWorkable(board){
  let d; try{ d = await getJSON(`https://apply.workable.com/api/v1/widget/accounts/${board}`); }catch(e){ return null; }
  return (d.jobs || []).map(j => ({ role:j.title, location:[j.city, j.country].filter(Boolean).join(', '), link:j.shortcode ? `https://apply.workable.com/${board}/j/${j.shortcode}/` : j.url, postedAt:(j.published_on || '').slice(0, 10) }));
}
async function readSmartRecruiters(board){
  let d; try{ d = await getJSON(`https://api.smartrecruiters.com/v1/companies/${board}/postings?limit=100`); }catch(e){ return null; }
  if(!d.totalFound) return null;
  return d.content.map(j => ({ role:j.name, location:[j.location?.city, j.location?.country === 'gb' ? 'United Kingdom' : j.location?.country].filter(Boolean).join(', '), link:`https://jobs.smartrecruiters.com/${board}/${j.id}`, postedAt:(j.releasedDate || '').slice(0, 10) }));
}
/* Eightfold (e.g. Millennium): JSON search API */
export async function readEightfold(src){
  const d = await getJSON(src.url);
  const base = new URL(src.url).origin;
  return (d.positions || []).map(j => ({ role:j.name, location:j.location || (j.locations || []).join('; '), link:j.canonicalPositionUrl || `${base}/careers/job/${j.id}`,
    postedAt:j.t_create ? new Date(j.t_create * 1000).toISOString().slice(0, 10) : '' }));
}
/* Jibe over iCIMS (e.g. SIG): JSON API */
export async function readJibe(src){
  let d = await getJSON(src.url, { headers:{ accept:'application/json' } }).catch(() => ({}));
  if(!(d.jobs || []).length){                        // some Jibe sites ignore the filter for bots — page through everything and filter to the UK
    const all = [];
    for(let page = 1; page <= 10; page++){
      const u = new URL(src.url); u.searchParams.delete('location'); u.searchParams.set('page', page); u.searchParams.set('limit', 100);
      let x; try{ x = await getJSON(u.href, { headers:{ accept:'application/json' } }); }catch(e){ break; }
      const js = x.jobs || []; if(!js.length) break; all.push(...js); await sleep(300);
      if(js.length < 5) break;
    }
    d = { jobs:all.filter(j => /united kingdom|london|\buk\b|england|scotland|wales/i.test(JSON.stringify(j.data || j).slice(0, 1500))) };
  }
  const site = src.jobBase || new URL(src.url).origin + '/jobs/';
  return (d.jobs || []).map(x => x.data || x).map(j => ({ role:j.title, location:[j.city, j.country].filter(Boolean).join(', '), link:site + (j.slug || j.req_id),
    postedAt:(j.posted_date || j.create_date || '').slice(0, 10), deadline:'' }));
}
/* Pinpoint (e.g. Oxford Economics): postings.json */
export async function readPinpoint(src){
  const d = await getJSON(src.url);
  return (d.data || []).map(j => ({ role:j.title, location:j.location?.name || j.location?.city || '', link:j.url, deadline:(j.deadline_at || '').slice(0, 10) }));
}
/* WordPress job posts (e.g. BNP Paribas UK): /wp-json/wp/v2/<type> */
export async function readWpJson(src){
  const d = await getJSON(src.url);
  return (Array.isArray(d) ? d : []).map(j => ({ role:htmlText(j.title?.rendered || j.title || ''), link:j.link, postedAt:(j.date || '').slice(0, 10),
    location:src.location || '', text:htmlText(j.content?.rendered || j.excerpt?.rendered || '') }));
}
/* Yello / recsolu job boards (e.g. Deutsche Bank campus): search JSON with the results' HTML inside */
export async function readRecsolu(src){
  const r = await get(src.url, { headers:{ accept:'application/json, text/html' } }); if(!r.ok) throw new Error('HTTP ' + r.status);
  const body = await r.text(); let html = body;
  try{ const j = JSON.parse(body); html = j.html || body; }catch(e){}
  const base = new URL(src.url).origin, seen = new Set(), out = [];
  for(const m of html.matchAll(/href="(\/jobs\/[\w-]{16,})(?:\?[^"]*)?"[^>]*>([\s\S]*?)<\/a>(?=([\s\S]{0,300}))/g)){
    if(seen.has(m[1])) continue; seen.add(m[1]);
    const t = htmlText(m[2]); if(!t) continue;
    const spans = [...m[3].matchAll(/<span>([^<]+)<\/span>/g)].map(x => htmlText(x[1]));
    const country = spans[0] || '', city = spans[1] || '';
    if(country && !/united kingdom|\buk\b|england|scotland|wales|northern ireland/i.test(country)) continue;
    out.push({ role:t, link:base + m[1], location:[city, country].filter(Boolean).join(', ') || src.location || '' });
  }
  return out;
}
/* Greenhouse boards whose titles omit "intern" (e.g. Jane Street): keep UK roles whose description says internship / graduate */
export async function readGreenhouseContent(src){
  const d = await getJSON(`https://boards-api.greenhouse.io/v1/boards/${src.board}/jobs?content=true`);
  return (d.jobs || []).filter(j => /london|united kingdom|\buk\b/i.test(j.location?.name || '')).map(j => {
    const text = htmlText(String(j.content || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    const kind = (text.match(/\b(summer internship|internship|intern|graduate|insight|placement)\b/i) || [])[1] || '';
    return { role:kind && !isEarly(j.title) ? `${j.title} (${/intern/i.test(kind) ? 'Internship' : kind[0].toUpperCase() + kind.slice(1)})` : j.title,
      location:j.location?.name || '', link:j.absolute_url, postedAt:(j.first_published || j.updated_at || '').slice(0, 10), text };
  });
}
/* Recruitee (e.g. BC Partners, PAI, IK Partners): public offers API */
export async function readRecruitee(src){
  const host = src.host || `${src.board}.recruitee.com`;
  const d = await getJSON(`https://${host}/api/offers/`);
  return (d.offers || []).map(j => ({ role:j.title, location:[j.city, j.country].filter(Boolean).join(', ') || j.location || '', link:j.careers_url || `https://${host}/o/${j.slug}`, postedAt:(j.published_at || j.created_at || '').slice(0, 10) }));
}
/* BambooHR careers list (e.g. 17Capital) */
export async function readBamboo(src){
  const d = await getJSON(`https://${src.board}.bamboohr.com/careers/list`);
  return (d.result || []).map(j => ({ role:j.jobOpeningName, location:[j.location?.city, j.location?.country].filter(Boolean).join(', '), link:`https://${src.board}.bamboohr.com/careers/${j.id}` }));
}
/* any public JSON job feed: {type:'json', url, items:'path.to.array', title, link, linkBase, location, posted} (dot paths allowed) */
export async function readJsonFeed(src){
  const d = await getJSON(src.url, { headers:{ accept:'application/json' } });
  const pick = (o, path) => String(path || '').split('.').filter(Boolean).reduce((a, k) => (a == null ? a : a[k]), o);
  const arr = src.items ? pick(d, src.items) : d;
  const day = v => { if(!v) return ''; const t = new Date(typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : (/\d{4}-\d{2}-\d{2}|GMT|UTC|Z$/.test(String(v)) ? v : v + ' UTC')); return isNaN(t) ? '' : t.toISOString().slice(0, 10); };
  return (Array.isArray(arr) ? arr : []).map(j => {
    const l = pick(j, src.link), loc = pick(j, src.location);
    return { role:String(pick(j, src.title) || '').trim(), link:l == null ? '' : (/^https?:/i.test(String(l)) ? String(l) : (src.linkBase || '') + l),
      location:Array.isArray(loc) ? loc.map(x => (typeof x === 'string' ? x : x?.name || x?.city || '')).filter(Boolean).join('; ') : (loc || src.location || ''), postedAt:day(pick(j, src.posted)) };
  }).filter(x => x.role && x.link);
}
function workdayPosted(s){
  if(!s) return '';
  const d = new Date(NOW);
  if(/today/i.test(s)) return TODAY;
  if(/yesterday/i.test(s)){ d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); }
  const m = s.match(/(\d+)\+?\s+days?/i); if(m){ d.setUTCDate(d.getUTCDate() - +m[1]); return d.toISOString().slice(0, 10) + (/\+/.test(s) ? '+' : ''); }
  return '';
}
export async function readWorkday(src){
  const api = `https://${src.host}/wday/cxs/${src.tenant}/${src.site}`;
  const ui = src.ui || `https://${src.host}/en-US/${src.site}`;
  const seen = new Map(); let firstError = null, anyOk = false;
  for(const q of src.terms || TERMS){
    for(let offset = 0; offset < 120; offset += 20){
      let d;
      try{ d = await getJSON(api + '/jobs', { method:'POST', headers:{ 'content-type':'application/json', accept:'application/json' }, body:JSON.stringify({ appliedFacets:{}, limit:20, offset, searchText:q }) }); anyOk = true; }
      catch(e){ firstError = firstError || e; break; }
      const posts = d.jobPostings || [];
      for(const p of posts) if(p.externalPath && !seen.has(p.externalPath)) seen.set(p.externalPath, p);
      if(posts.length < 20 || offset + 20 >= (d.total || 0)) break;
      await sleep(200);
    }
  }
  if(!anyOk) throw firstError || new Error('no response');
  return [...seen.values()].map(p => ({
    role:p.title, location:p.locationsText || '', link:ui + p.externalPath, postedAt:workdayPosted(p.postedOn),
    detail:async () => {
      const x = await getJSON(api + p.externalPath, { headers:{ accept:'application/json' } });
      const i = x.jobPostingInfo || {};
      return { text:htmlText(i.jobDescription), location:[i.location, ...(i.additionalLocations || [])].filter(Boolean).join(', '), postedAt:workdayPosted(i.postedOn) || undefined };
    },
  }));
}
export async function readOracle(src){
  const base = `https://${src.host}/hcmRestApi/resources/latest`;
  const seen = new Map(); let firstError = null, anyOk = false;
  for(const q of src.terms || TERMS){
    for(let offset = 0; offset < 200; offset += 50){
      const finder = `findReqs;siteNumber=${src.site},facetsList=LOCATIONS;WORK_LOCATIONS;TITLES;CATEGORIES;POSTING_DATES,limit=50,offset=${offset},keyword="${q}",sortBy=POSTING_DATES_DESC`;
      let d;
      try{ d = await getJSON(`${base}/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=${encodeURIComponent(finder)}`, { headers:{ accept:'application/json' } }); anyOk = true; }
      catch(e){ firstError = firstError || e; break; }
      const it = (d.items || [])[0] || {}; const list = it.requisitionList || [];
      for(const j of list) if(!seen.has(j.Id)) seen.set(j.Id, j);
      if(list.length < 50 || offset + 50 >= (it.TotalJobsCount || 0)) break;
      await sleep(200);
    }
  }
  if(!anyOk) throw firstError || new Error('no response');
  return [...seen.values()].map(j => ({
    role:j.Title, location:[j.PrimaryLocation, j.PrimaryLocationCountry, ...(j.secondaryLocations || []).map(s => s.Name)].filter(Boolean).join(', '),
    link:`https://${src.host}/hcmUI/CandidateExperience/en/sites/${src.site}/job/${j.Id}`, postedAt:(j.PostedDate || '').slice(0, 10),
    detail:async () => {
      const f = `ById;Id="${j.Id}",siteNumber=${src.site}`;
      const x = await getJSON(`${base}/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=${encodeURIComponent(f)}`, { headers:{ accept:'application/json' } });
      const i = (x.items || [])[0] || {};
      return { text:htmlText([i.ExternalDescriptionStr, i.ExternalResponsibilitiesStr, i.ExternalQualificationsStr].join(' ')) };
    },
  }));
}
export async function readSitemap(src){
  const urls = [], queue = [src.url], idx = src.indexPattern ? new RegExp(src.indexPattern, 'i') : null; let n = 0;
  while(queue.length && n < 25){
    const u = queue.shift(); n++;
    let x; try{ const r = await get(u); if(!r.ok) continue; x = await r.text(); }catch(e){ if(n === 1) throw e; continue; }
    if(/<sitemapindex/i.test(x)){ for(const m of x.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) if(!idx || idx.test(m[1])) queue.push(m[1].replace(/&amp;/g, '&')); continue; }
    for(const m of x.matchAll(/<url>([\s\S]*?)<\/url>/g)){
      const loc = (m[1].match(/<loc>\s*([^<]+?)\s*<\/loc>/) || [])[1]; const lm = (m[1].match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/) || [])[1];
      if(loc) urls.push({ loc:loc.replace(/&amp;/g, '&'), lastmod:lm || '' });
    }
  }
  const re = new RegExp(src.pattern, 'i');
  const hits = urls.filter(u => re.test(u.loc));
  const seg = (u, i) => { const p = new URL(u).pathname.split('/').filter(Boolean); return p[i < 0 ? p.length + i : i] || ''; };
  const out = hits.map(u => {
    const path = new URL(u.loc).pathname.split('/').filter(Boolean);
    const slug = src.slugIndex != null ? seg(u.loc, src.slugIndex) : path.reduce((a, b) => (b.length > a.length && !/^\d+$/.test(b) ? b : a), '');
    return { role:deslug(slug), link:u.loc, location:src.location || (src.cityIndex != null ? deslug(seg(u.loc, src.cityIndex)) : ''), postedAt:(u.lastmod || '').slice(0, 10) };
  });
  if(src.include){ const inc = new RegExp(src.include, 'i'); for(let i = out.length - 1; i >= 0; i--) if(!inc.test(out[i].role + ' ' + out[i].link)) out.splice(i, 1); }
  if(src.titleFrom === 'page'){
    const pick = out.slice(0, src.maxPages || 150);
    await pool(pick, 4, async o => {
      try{
        const r = await get(o.link); if(!r.ok) return; const h = await r.text();
        const t = (h.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || h.match(/<title>([^<]+)<\/title>/i) || [])[1];
        if(t) o.role = htmlText(t).replace(/\s*[|–-]\s*(Springpod|Coursera).*$/i, '').trim();
        o.text = htmlText(h).slice(0, 20000);
      }catch(e){}
    });
    return pick;
  }
  return out;
}
export async function readCoursera(src){
  const out = [];
  for(const slug of src.courses || []){
    const url = `https://www.coursera.org/learn/${slug}`;
    try{
      const r = await get(url); if(!r.ok){ log({ company:'Coursera', type:'course', target:url, ok:false, error:'HTTP ' + r.status }); continue; }
      const h = await r.text(), text = htmlText(h);
      const title = htmlText((h.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || h.match(/<title>([^<]+)<\/title>/i) || [])[1] || deslug(slug)).replace(/\s*\|\s*Coursera.*$/i, '');
      const provider = (h.match(/"provider"\s*:\s*\{[^}]*?"name"\s*:\s*"([^"]+)"/) || h.match(/"partnerName"\s*:\s*"([^"]+)"/) || [])[1] || '';
      out.push({ role:title + (provider ? ` (${provider})` : ''), link:url, location:'Online', price:priceFrom(text), text:text.slice(0, 30000), programme:'Online course' });
    }catch(e){ log({ company:'Coursera', type:'course', target:url, ok:false, error:e.message }); }
    await sleep(400);
  }
  return out;
}
export function priceFrom(text){
  const parts = [];
  if(/enrol+ for free|free enrol+ment|audit (?:this course )?for free|free course|start for free/i.test(text)) parts.push('Free to enrol');
  const money = text.match(/(?:£|US\$|\$|€)\s?\d[\d,]*(?:\.\d\d)?(?:\s?(?:\/|per)\s?(?:month|mo|year|yr))?/i);
  if(money) parts.push(money[0].replace(/\s+/g, ''));
  if(/included with coursera plus/i.test(text)) parts.push('certificate via Coursera Plus');
  else if(/purchase (?:a|the) certificate|paid certificate|certificate for a fee/i.test(text)) parts.push('paid certificate');
  if(/financial aid available/i.test(text)) parts.push('financial aid available');
  return parts.join(' · ') || 'See course page';
}

/* ---------------------------------------------------------------- links on job systems we can recognise */
export function atsFromLink(href){
  let m;
  if((m = href.match(/^https?:\/\/([\w-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([^\/?#]+)/)) && !/^(wday|job)$/i.test(m[3])) return { type:'workday', host:`${m[1]}.${m[2]}.myworkdayjobs.com`, tenant:m[1], site:m[3] };
  if((m = href.match(/^https?:\/\/(wd\d+)\.myworkdaysite\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?recruiting\/([^\/]+)\/([^\/?#]+)/))) return { type:'workday', host:`${m[1]}.myworkdaysite.com`, tenant:m[2], site:m[3], ui:`https://${m[1]}.myworkdaysite.com/recruiting/${m[2]}/${m[3]}` };
  if((m = href.match(/^https?:\/\/([\w.-]+\.oraclecloud\.com)\/hcmUI\/CandidateExperience\/[a-z]{2}(?:-[A-Z]{2})?\/sites\/([^\/?#]+)/))) return { type:'oracle', host:m[1], site:m[2] };
  if((m = href.match(/^https?:\/\/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board\?for=)?([\w-]+)/)) && m[1] !== 'embed') return { type:'greenhouse', board:m[1] };
  if((m = href.match(/^https?:\/\/jobs(?:\.eu)?\.lever\.co\/([\w-]+)/))) return { type:'lever', board:m[1] };
  if((m = href.match(/^https?:\/\/jobs\.ashbyhq\.com\/([\w.-]+)/))) return { type:'ashby', board:m[1] };
  return null;
}
export function titleFromLink(href){
  let m;
  if(/ambertrack\.global\/.+LAYER1=/i.test(href)){
    try{ const q = new URL(href.replace(/&amp;/g, '&')).searchParams; const L = i => (q.get('LAYER' + i) || '').replace(/\+/g, ' ');
      return [L(1), L(2), L(3)].filter(Boolean).join(' – ') + (L(4) || L(5) ? ` (${[L(4), L(5)].filter(Boolean).join(', ')})` : ''); }catch(e){}
  }
  if((m = href.match(/\/opp\/\d+-([^\/?#]+)/))) return deslug(m[1]);                                      // Oleeo (tal.net)
  if((m = href.match(/\/JobDetail\/([^\/?#]+)\/\d+/))) return deslug(m[1]);                                // Avature
  if((m = href.match(/myworkday(?:jobs|site)\.com\/.*\/job\/(?:[^\/]+\/)?([^\/?#]+?)_[A-Za-z0-9-]+\/?(?:[?#]|$)/))) return deslug(m[1]); // Workday
  return '';
}
/* exact-page links: an ATS posting, a /job/… page, or a URL carrying a job id */
export function cleanTitle(t){
  let opens = '';
  t = String(t || '').replace(/\s*\(opens in (a )?new (window|tab)\)\s*/i, ' ');
  const m = t.match(/^\s*(?:coming|opening|opens)\s+((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+20\d\d|20\d\d|soon)\s*[-–:|]?\s*/i);
  if(m){
    const mm = m[1].match(/^([a-z]{3})[a-z]*\.?\s+(20\d\d)/i), mi = mm ? 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(mm[1].toLowerCase()) / 3 + 1 : 0;
    opens = mi ? `${mm[2]}-${String(mi).padStart(2, '0')}-01` : 'soon'; t = t.slice(m[0].length);
  }
  return { title:t.replace(/\s+/g, ' ').trim(), opens };
}
export function isDeep(href){
  if(!href) return false;
  try{
    const u = new URL(href), p = u.pathname + u.search;
    if(/coursera\.org\/learn\/|\/course\/[^/]+\/[^/]+/i.test(href)) return true;
    if(/\/(roles?|jobs?|vacanc(y|ies)|opportunit(y|ies)|positions?|programmes?|programs?|opp|postings?)\/\d{4,}(\/|$|\?)/i.test(p)) return true;
    const last = u.pathname.split('/').filter(Boolean).pop() || '';
    if(/\/(events?|recruiting-events[^/]*)\//i.test(u.pathname) && last.replace(/\.html?$/, '').split('-').length >= 4) return true;   // a named event page
    if(/\/(opportunit(y|ies)|vacanc(y|ies)|jobs?|roles?|careers?\/details)\//i.test(u.pathname) && last.split('-').length >= 4 && /20\d\d|intern|analyst|insight|graduate|programme|placement|scheme/i.test(last)) return true;
    if(/\/(job|jobs|opp|jobdetail|job-detail|requisitions?|vacanc(y|ies)|positions?|postings?|details?)\/[^/?#]{3,}/i.test(p) && /\d{4,}|[a-z]+-[a-z]+-[a-z]+/i.test(p)) return true;
    if(/[?&](jobid|job_id|jobreq|reqid|req_id|requisitionid|vacancyid|posting|gh_jid|id)=\w{3,}/i.test(u.search)) return true;
    if(/findapprenticeship\.service\.gov\.uk\/apprenticeship\/(VAC)?\d+|recruitee\.com\/o\/[\w-]+|bamboohr\.com\/careers\/\d+|teamtailor\.com\/jobs\/\d+|\/jobs\/\d{4,}-[a-z0-9-]+|charliehr\.com\/job-openings\/[\w-]+|pinpointhq\.com\/(en\/)?postings\/[0-9a-f-]{20,}|icims\.com\/jobs\/\d+|jobvite\.com\/[^/]+\/job\/\w+|kallidusrecruit\.com\/VacancyInformation|VacancyInformation\.aspx\?VId=\d+|cvmailuk\.com\/.+jobId=\d+|viRecruitSelfApply|job\/detail\.php\?record=\d+|smartrecruiters\.com\/.+\/[0-9a-f]{8}-[0-9a-f-]{20,}|smartrecruiters\.com\/[^/]+\/\d{9,}|smrtr\.io\/[\w-]{4,}|apply\.candidats\.io\/[0-9a-f-]{36}|apply\.candidx\.io\/[0-9a-f-]{36}|\.app\.candidx\.io\/|ambertrack\.global\/.+LAYER1=|workable\.com\/(.+\/)?j\/[0-9A-F]{6,}|recsolu\.com\/jobs\/[\w-]{16,}|tfaforms\.net\/\d+|job-offer\/[a-z0-9-]{8,}|\/emergingtalent\/job\/|janestreet\.com\/join-jane-street\/(position|apply)\/\d+|greenhouse\.io\/.+\/jobs\/\d+|lever\.co\/[^/]+\/[0-9a-f-]{20,}|ashbyhq\.com\/[^/]+\/[0-9a-f-]{20,}|workable\.com\/.+\/j\/|smartrecruiters\.com\/[^/]+\/\d+|myworkdayjobs\.com\/.+\/job\/|tal\.net\/.+\/opp\/|avature\.net\/.+JobDetail|oraclecloud\.com\/.+\/job\/\d+|successfactors|eightfold\.ai\/careers\/job|icims\.com\/jobs\/\d+|taleo\.net\/.+job=|brassring|springpod\.com\/(virtual-work-experience|subject-spotlights)\/|suttontrust\.com\/.+\/course\//i.test(href)) return true;
  }catch(e){}
  return false;
}
/* rows that are just a careers hub, not a programme */
export const HUB_ROLE = /^(careers?|join us|talent (network|community)|.*talent (network|community).*|search jobs|all jobs|current vacancies|apply|learn about .*|.* overview|about us|why join us|meet our people|our people|faqs?|contact us|early careers? talent network)( \(opens in new window\))?$/i;
export const JUNK_TITLE = /shares? (her|his|their) (journey|story)|my (experience|journey|story)|find out more|learn more|read (more|about)|^find |^join (our |the )?.*(network|community)|^meet |stories|story:|blog|podcast|faqs?\b|how to apply|hints? (and|&) tips|^our (early careers? )?programmes?$|students? (&|and) graduates?|university students|schools? (and|&) apprenticeships|^students?$|^graduates?$|^early careers?$|^explore |^discover (our|more)|^why |^life at |^about |^contact |privacy|cookie|terms (&|and)|sign ?in|log ?in|register your interest$|recent graduates$|homepage|research funding|^search (for|our)\b|^search$/i;
const LISTING_TXT = /\b(view|see|browse|explore|search|find)\b.{0,20}\b(opportunit|vacanc|roles?|jobs?|programmes?|positions?|openings?)|current (opportunit|vacanc)|open (roles|positions)|job search|all opportunities|apply now|apply here|start (your )?application/i;
const APPLY_TXT = /^(apply( now| here| online| today| for (this|the) (role|programme|position))?|start (your )?application|begin application|register( now| here| your interest)?|submit (an )?application|apply via .*|view (the )?(role|job|vacancy|posting)|application form)$/i;
/* on a programme page, find the button that goes to the actual application */
export function applyLinkOf(links, pageUrl){
  const cand = links.filter(l => l.h && /^https?:/i.test(l.h) && l.h.split('#')[0] !== pageUrl.split('#')[0]);
  const score = l => (APPLY_TXT.test(l.t) ? 4 : /apply|application|register/i.test(l.t) ? 2 : 0) + (isDeep(l.h) ? 3 : 0) + (atsFromLink(l.h) ? 1 : 0);
  const best = cand.map(l => [score(l), l]).filter(([s, l]) => s >= 4 && (isDeep(l.h) || APPLY_TXT.test(l.t))).sort((a, b) => b[0] - a[0])[0];
  return best ? best[1].h : '';
}
/* same programme? (vacation scheme ↔ vacation scheme 2027 etc.) */
const KIND = [/vacation|vac scheme/i, /training contract/i, /spring|insight|discovery|first[- ]year|open day/i, /summer (analyst|intern)|summer internship|\bsummer\b/i, /off[- ]cycle/i, /placement|industrial|year in industry/i, /apprentice/i, /graduate|analyst programme|trainee/i, /virtual/i, /intern/i];
export const CATEGORY = /^(students?( (&|and) graduates?)?|graduates?( programmes?)?|internships?( programmes?)?|apprenticeships?( programmes?)?|placements?|industrial placements?|insight( programmes?| days?)?|early insight|spring (weeks?|insights?)|work experience|pre-?internships?|early careers?( overview)?|programmes?|opportunities|learn about .*|.* overview)$/i;
export const kindOf = t => { const i = KIND.findIndex(r => r.test(t)); return i; };
const GENERIC = /^(apply( now| here| today)?|find out more|learn more|read more|more info(rmation)?|view( (role|job|details|programme|opportunity))?|details|register( (now|interest))?|click here|here|explore|discover more|see more|open|›|→|>)$/i;

/* ---------------------------------------------------------------- firms' own pages (real browser) */
let browser = null;
async function getBrowser(){
  if(browser !== null) return browser;
  try{ const { chromium } = await import('playwright'); browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath:process.env.CHROMIUM_PATH } : {}); }
  catch(e){ console.warn('⚠ Playwright not installed — skipping firms’ own pages. Run: npm i playwright && npx playwright install chromium'); browser = false; }
  return browser;
}
const UK_WORDS = /london|\buk\b|united kingdom|emea|england|scotland|wales|belfast|edinburgh|glasgow|manchester|leeds|birmingham|bristol|cardiff|newcastle|nottingham|sheffield|liverpool/i;
const HUMAN = /verify (?:you are|you're) (?:a )?human|are you a robot|captcha|quick check needed|access denied|unusual traffic/i;
/* Many careers sites put the city in the job URL, e.g. careers.arm.com/job/seoul/<title>/33099/<id> or search.jobs.barclays/job/knutsford/... */
export function cityInUrl(href){
  try{
    const p = new URL(href).pathname.split('/').filter(Boolean);
    const i = p.findIndex(x => /^jobs?$/i.test(x));
    if(i >= 0 && p.length >= i + 4 && /^\d+$/.test(p[p.length - 1]) && /^[a-z][a-z-]+$/i.test(p[i + 1]) && !/^(en|en-gb|gb|uk|details?|view|apply|search)$/i.test(p[i + 1])) return decodeURIComponent(p[i + 1]).replace(/-/g, ' ');
  }catch(e){}
  return '';
}
const UK_PLACE = loc => REGIONS.some(([, re]) => re.test(loc));
/* the best location we can actually see for a link: city in the URL, then a UK city named next to it, then what the source says.
   Returns null when the link is clearly somewhere outside the UK. Never guesses London. */
export function locationFor(href, ctx, fallback){
  const c = cityInUrl(href);
  if(c){
    if(UK_PLACE(c)) return c.replace(/\b\w/g, m => m.toUpperCase()) + ', United Kingdom';
    if(NOT_UK.test(c) || !UK.test(c)) return null;            // a city in the URL that isn't a UK place → not a UK role
  }
  const near = String(ctx || '').slice(0, 400);
  for(const [r, re] of REGIONS){ const m = near.match(re); if(m && !(NOT_UK.test(near) && !UK.test(near) && !/london/i.test(m[0]))) return m[0].replace(/\b\w/g, x => x.toUpperCase()) + ', United Kingdom'; }
  return fallback || 'United Kingdom';
}
/* shared job platforms list other companies' jobs too ("similar jobs"); keep only this firm's */
const MULTI_TENANT = /^(jobs\.smartrecruiters\.com|careers\.smartrecruiters\.com|boards\.greenhouse\.io|job-boards\.(eu\.)?greenhouse\.io|jobs\.lever\.co|jobs\.eu\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com)$/i;
const squash = x => String(x || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
export function sameFirmLink(href, company, startUrl){
  let u; try{ u = new URL(href); }catch(e){ return true; }
  if(!MULTI_TENANT.test(u.hostname)) return true;
  const t = squash(u.pathname.split('/').filter(Boolean)[0]);
  if(!t) return true;
  try{ const s = new URL(startUrl); if(MULTI_TENANT.test(s.hostname) && squash(s.pathname.split('/').filter(Boolean)[0]) === t) return true; }catch(e){}
  const c = squash(String(company || '').replace(/\b(group|plc|llp|ltd|limited|inc|the|uk|international|holdings?)\b/gi, ''));
  return !!c && (t.includes(c.slice(0, 8)) || c.includes(t.slice(0, 8)));
}
export const NON_UK_URL = /\/(americas|asia-pacific|apac|north-america|latin-america|japan|india|china|hong-kong|singapore|australia|middle-east|united-states)\//i;
export const cleanHref = h => String(h || '').replace(/\/xf-[0-9a-f]{6,}(?=\/)/i, '').replace(/&amp;/g, '&');
const grabLinks = page => page.evaluate(() => [...document.querySelectorAll('a[href]')].map(a => ({ t:(a.innerText || a.getAttribute('aria-label') || a.title || '').replace(/\s+/g, ' ').trim(), h:String(a.href).replace(/\/xf-[0-9a-f]{6,}(?=\/)/i, ''), ctx:(a.closest('li,article,tr,[class*=card],[class*=item],div') || a).innerText.replace(/\s+/g, ' ').slice(0, 600) })));
async function openPage(b, url){
  if(!(await allowed(url))) throw Object.assign(new Error('blocked by robots.txt'), { robots:true });
  const page = await b.newPage({ userAgent:UA_STRING });
  const resp = await page.goto(url, { waitUntil:'domcontentloaded', timeout:35000 }).catch(e => { page.close().catch(() => {}); throw e; });
  if(resp && resp.status() >= 400){ await page.close().catch(() => {}); throw new Error('HTTP ' + resp.status()); }
  await page.waitForLoadState('networkidle', { timeout:12000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const text = (await page.evaluate(() => document.body ? document.body.innerText : '')).replace(/\s+/g, ' ');
  if(HUMAN.test(text.slice(0, 1500))){ await page.close().catch(() => {}); throw new Error('human check shown — skipped'); }
  return { page, text };
}
/* visit a general programme page and return the exact application link on it (plus page details) */
function pickJobs(links, url){
  const seen = new Set();
  return links.filter(l => isDeep(l.h) && l.h.split('#')[0] !== url.split('#')[0])
    .map(l => ({ ...l, t:cleanTitle((l.t && !GENERIC.test(l.t) && !APPLY_TXT.test(l.t) && l.t.length >= 6 ? l.t : titleFromLink(l.h) || '')).title }))
    .filter(l => l.t && l.t.length <= 160 && !HUB_ROLE.test(l.t) && !JUNK_TITLE.test(l.t) && !seen.has(l.h) && seen.add(l.h));
}
async function readAny(url){
  const b = await getBrowser();
  let pg = null, links = [], text = '';
  if(b){
    try{ pg = await openPage(b, url); links = await grabLinks(pg.page); text = pg.text; }
    catch(e){ if(e.robots || /human check|HTTP 40[13]|HTTP 429/.test(e.message)) return null; }
    finally{ if(pg) await pg.page.close().catch(() => {}); }
  }
  if(!links.some(l => isDeep(l.h))){ try{ const h = await htmlLinks(url); links = links.concat(h.links); text = text || h.text; }catch(e){ if(!links.length) return null; } }
  return { links, text };
}
/* visit a general page and dig for the specific application pages behind it:
   1) roles linked on the page itself; 2) otherwise follow its Apply / "view opportunities" link (≤2 hops) and look there.
   Never swaps one general page for another — if nothing specific is found, the caller keeps the original page. */
export async function resolveApply(url, depth = 2, visited = new Set()){
  const key = url.split('#')[0];
  if(visited.has(key)) return null; visited.add(key);
  const r = await readAny(url); if(!r) return null;
  const { links, text } = r;
  const jobs = pickJobs(links, url);
  const ats = links.map(l => atsFromLink(l.h)).filter(Boolean);
  let link = applyLinkOf(links, url);
  if(!jobs.length && depth > 0){
    const host = h => { try{ return new URL(h).hostname.replace(/^www\./, ''); }catch(e){ return ''; } };
    const nexts = [link, ...links.filter(l => LISTING_TXT.test(l.t)).map(l => l.h)]
      .filter((h, i, a) => h && !isDeep(h) && a.indexOf(h) === i && h.split('#')[0] !== key && !/linkedin|facebook|twitter|instagram|youtube|mailto:/i.test(h)
        && (host(h) === host(url) || atsFromLink(h) || /careers?|jobs?|apply|recruit|tal\.net|candid|ambertrack|smartrecruiters|workable|eightfold|oraclecloud|successfactors|recsolu/i.test(host(h))))
      .slice(0, 3);
    for(const n of nexts){
      const deeper = await resolveApply(n, depth - 1, visited);
      if(deeper && (deeper.jobs.length || deeper.link)){ return { ...deeper, text:text + ' ' + deeper.text, ats:ats.concat(deeper.ats), via:n }; }
      await sleep(400);
    }
  }
  if(link && !isDeep(link)) link = '';
  return { link, jobs, text, ats };
}
/* keep the links on a page that are UK early-careers roles (shared by the browser and raw-HTML readers) */
function collectLinks(links, src, seen, items, ats){
  const before = items.length;
  collectLinks1(links, src, seen, items, ats);
  if(src.linkPattern && items.length === before && !src.strictPattern){
    collectLinks1(links.filter(l => l.h && isDeep(l.h)), { ...src, linkPattern:null }, seen, items, ats);   // pattern out of date → any specific role links on the page
  }
}
function collectLinks1(links, src, seen, items, ats){
  const pat = src.linkPattern ? new RegExp(src.linkPattern, 'i') : null, inc = src.include ? new RegExp(src.include, 'i') : null;
      for(const l of links){
        if(!l.h || !/^https?:/i.test(l.h)) continue;
        const board = atsFromLink(l.h); if(board) ats.set(JSON.stringify(board), board);
        if(seen.has(l.h)) continue;
        let title = l.t;
        if(!title || GENERIC.test(title) || title.length < 6) title = titleFromLink(l.h) || '';
        if(src.titleFrom === 'url'){ const p = new URL(l.h).pathname.split('/').filter(Boolean); title = deslug(p[p.length - 1]) + (p.length > 1 ? ' — ' + deslug(p[p.length - 2]) : ''); }
        title = title.replace(/\s*\(opens in (a )?new (window|tab)\)\s*/i, ' ').trim();
        if(!title || title.length > 160 || HUB_ROLE.test(title) || JUNK_TITLE.test(title)) continue;
        if(pat ? !pat.test(l.h) : !(isEarly(title) || titleFromLink(l.h))) continue;
        if(inc && !inc.test(title + ' ' + l.ctx)) continue;
        if(NOT_UK.test(title) && !UK_WORDS.test(title)) continue;                         // the title names somewhere outside the UK
        if(NON_UK_URL.test(l.h) && !UK_WORDS.test(title)) continue;                       // a page for another region
        if(!UK_WORDS.test(title) && NOT_UK.test(l.ctx) && !UK_WORDS.test(l.ctx)) continue;
        if(!sameFirmLink(l.h, src.company, src.url)) continue;                             // another company's job on a shared platform
        const city = src.cityFromUrl ? (new URL(l.h).pathname.split('/').filter(Boolean)[src.cityFromUrl] || '') : '';
        const location = city && UK_PLACE(deslug(city)) ? deslug(city) + ', United Kingdom' : locationFor(l.h, l.ctx, src.location);
        if(!location) continue;                                                            // the link itself says it's outside the UK
        seen.add(l.h);
        items.push({ role:title, link:l.h, live:statusIn(l.ctx), deadline:deadlineIn(l.ctx), opens:opensIn(l.ctx), notes:notesFrom(l.ctx).slice(0, 2), location });
      }
}
/* raw HTML (no browser): used when a page shows no links in the browser, or the browser can't load it */
export async function htmlLinks(url){
  if(!(await allowed(url))) throw Object.assign(new Error('blocked by robots.txt'), { robots:true });
  const r = await get(url); if(!r.ok) throw new Error('HTTP ' + r.status);
  const html = await r.text();
  if(HUMAN.test(html.slice(0, 4000).replace(/<[^>]+>/g, ' '))) throw new Error('human check shown — skipped');
  const out = []; const re = /<a\b[^>]*?href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi; let m;
  while((m = re.exec(html))){
    let h; try{ h = cleanHref(new URL(m[1].replace(/&amp;/g, '&'), url).href); }catch(e){ continue; }
    const t = m[2].replace(/<[^>]+>/g, ' ').replace(/&#(\d+);/g, (x, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&').replace(/&#0?39;|&rsquo;/g, "'").replace(/&nbsp;/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim();
    const i = m.index, ctx = html.slice(Math.max(0, i - 300), i + 600).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    out.push({ t, h, ctx });
  }
  return { links:out, text:html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}
export async function scanPage(src){
  const b = await getBrowser(); if(!b) throw new Error('browser unavailable');
  const urls = [src.url];
  for(let n = 2; n <= (src.pages || 1); n++) urls.push((src.pageUrl || '{url}/{n}').replace('{url}', src.url.replace(/\/$/, '')).replace('{n}', n).replace('{o}', (n - 1) * (src.pageSize || 25)));
  const seen = new Set(), items = [], ats = new Map(); let pageNotes = [];
  for(const [i, url] of urls.entries()){
    let pg;
    try{ pg = await openPage(b, url); }
    catch(e){
      if(e.robots || /human check|HTTP 40[13]|HTTP 429/.test(e.message) || src.type !== 'links'){ if(i === 0) throw e; break; }
      try{ const h = await htmlLinks(url); const before = items.length; if(i === 0) pageNotes = notesFrom(h.text); collectLinks(h.links, src, seen, items, ats); if(i > 0 && items.length === before) break; continue; }
      catch(e2){ if(i === 0) throw e; break; }
    }
    try{
      const { page, text } = pg;
      if(i === 0) pageNotes = notesFrom(text);
      if(src.type === 'programme'){
        items.push({ role:src.title, link:src.url, progPage:true, live:statusIn(text), ...detailsOf(text), location:src.location || 'United Kingdom' });
        if(src.exactPage) items[items.length - 1].exact = true;       // a page dedicated to this one programme
        break;
      }
      const links = await grabLinks(page);
      const before = items.length;
      collectLinks(links, src, seen, items, ats);
      if(src.textList && items.length === before){
        const lines = await page.evaluate(() => (document.body ? document.body.innerText : '').split('\n').map(t => t.trim()).filter(Boolean));
        for(const t of [...new Set(lines)]) if(t.length >= 6 && t.length <= 120 && isEarly(t) && !JUNK_TITLE.test(t) && !HUB_ROLE.test(t)) items.push({ role:t, link:url, live:'open', location:src.location || 'United Kingdom', exact:false });
      }
      if(i > 0 && items.length === before) break;          // ran out of pages
    }finally{ await pg.page.close().catch(() => {}); }
    if(i < urls.length - 1) await sleep(800);
  }
  if(src.type === 'links' && !items.length){        // browser saw nothing: try the raw HTML (many pages list roles server-side)
    for(const [i, url] of urls.entries()){
      try{ const h = await htmlLinks(url); const before = items.length; collectLinks(h.links, src, seen, items, ats); if(i > 0 && items.length === before) break; }catch(e){ break; }
      await sleep(600);
    }
  }
  // general pages → follow them: a page listing specific roles is replaced by those roles; otherwise use its Apply link;
  // if neither exists the general page stays (it's the best link there is)
  let followed = 0; const out = [];
  for(const it of items){
    if(it.exact || isDeep(it.link) || src.textList || followed >= (src.maxFollow ?? 30)){ out.push(it); continue; }
    followed++;
    const r = await resolveApply(it.link);
    if(!r){ out.push(it); continue; }
    const d = detailsOf(r.text);
    for(const bd of r.ats) ats.set(JSON.stringify(bd), bd);
    const ukOk = j => !(NON_UK_URL.test(j.h) && !UK_WORDS.test(j.t)) && !(NOT_UK.test(j.t) && !UK_WORDS.test(j.t)) && !(!UK_WORDS.test(j.t) && NOT_UK.test(j.ctx || '') && !UK_WORDS.test(j.ctx || ''));
    // a programme page links to all sorts (senior jobs, other firms' "similar jobs"), so only early-careers roles from this firm count
    const looseOk = src.all && src.type !== 'programme' && !it.progPage;
    const specific = r.jobs.filter(j => !seen.has(j.h) && !EXCLUDE.test(j.t) && (isEarly(j.t) || looseOk || (CATEGORY.test(it.role) && !it.progPage)) && ukOk(j)
      && sameFirmLink(j.h, src.company, src.url) && locationFor(j.h, j.ctx, it.location) !== null);
    const k = kindOf(it.role);
    const same = specific.filter(j => k >= 0 && kindOf(j.t) === k);
    for(const j of specific){ seen.add(j.h); out.push({ role:j.t, link:j.h, info:it.link, live:statusIn(j.ctx || ''), deadline:deadlineIn(j.ctx || '') || (specific.length === 1 ? d.deadline : ''), opens:opensIn(j.ctx || ''), notes:notesFrom(j.ctx || '').slice(0, 2), location:locationFor(j.h, j.ctx, /london/i.test(it.location || '') && !src.location ? 'United Kingdom' : it.location) }); }
    const replaced = same.length || (specific.length && ((CATEGORY.test(it.role) && !it.progPage) || JUNK_TITLE.test(it.role)));
    if(!replaced){
      for(const f of ['deadline', 'opens', 'visa']) if(!it[f] && d[f]) it[f] = d[f];
      if(!it.live || it.live === 'check') it.live = statusIn(r.text);
      if((!it.notes || !it.notes.length) && d.notes.length) it.notes = d.notes.slice(0, 3);
      if(r.link && isDeep(r.link)){ it.info = it.link; it.link = r.link; }
      out.push(it);
    }
    await sleep(500);
  }
  items.length = 0; items.push(...out);
  return { items, ats:[...ats.values()], pageNotes };
}


/* ---------------------------------------------------------------- discovering new firms */
export function sectorGuess(name, roles = ''){
  const t = (name + ' ' + roles).toLowerCase();
  if(/\bllp\b|\blaw\b|legal|solicitor|training contract|vacation scheme|chambers/.test(t)) return 'Law';
  if(/consult|advisory|accountan|audit|\btax\b|deloitte|kpmg|\bey\b|strategy&/.test(t)) return 'Consulting & Accounting';
  if(/capital|asset|invest|fund|trading|quant|hedge|securities|markets|wealth|equity/.test(t)) return /private equity|ventures?\b|\bvc\b/.test(t) ? 'Private Equity & VC' : 'Investment (HF / AM / ER)';
  if(/\bbank|banking|financial group/.test(t)) return 'Banking';
  if(/tech|software|engineer|data|\bai\b|labs|cloud|cyber|digital|platform/.test(t)) return 'AI & Tech';
  return 'Other';
}
const deslugName = s => String(s || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase()).trim();
export async function boardName(b){
  try{ if(b.type === 'greenhouse'){ for(const h of ['boards-api.greenhouse.io', 'boards-api.eu.greenhouse.io']){ try{ const d = await getJSON(`https://${h}/v1/boards/${b.board}`); if(d && d.name) return d.name; }catch(e){} } } }catch(e){}
  return deslugName(b.board || b.tenant || '');
}
const NAME_JUNK = /^(logo|image|icon|photo|picture|banner|arrow|close|menu|search|home|linkedin|twitter|facebook|instagram|youtube|tiktok|x|click|read more|learn more|partner|partners|sponsor|client|clients)$/i;
export function cleanName(s){
  s = String(s || '').replace(/\s*(logo|brand ?mark|image|icon)s?\b\s*/ig, ' ').replace(/[_|]+/g, ' ').replace(/\s+/g, ' ').trim();
  if(s.length < 2 || s.length > 45 || NAME_JUNK.test(s) || /^\d+$/.test(s) || /https?:|\.(png|jpe?g|svg|webp)$/i.test(s)) return '';
  return s;
}
/* a page listing employers (logos / names) → firm names + any job boards it links to */
export async function scanDiscover(src){
  const b = await getBrowser(); if(!b) throw new Error('browser unavailable');
  const pg = await openPage(b, src.url);
  try{
    const raw = await pg.page.evaluate(sel => {
      const root = sel ? document.querySelectorAll(sel) : [document.body];
      const out = { alts:[], texts:[], links:[] };
      root.forEach(r => {
        r.querySelectorAll('img[alt]').forEach(i => out.alts.push(i.getAttribute('alt')));
        r.querySelectorAll('a[href]').forEach(a => { out.links.push(a.href); if(sel) out.texts.push((a.innerText || a.title || '').trim()); });
      });
      return out;
    }, src.selector || '');
    const names = [...new Set([...raw.alts, ...raw.texts].map(cleanName).filter(Boolean))];
    const ats = raw.links.map(atsFromLink).filter(Boolean);
    return { names, ats };
  }finally{ await pg.page.close().catch(() => {}); }
}

/* ---------------------------------------------------------------- helpers */
export async function pool(items, n, fn){ const out = []; let i = 0; await Promise.all(Array.from({ length:Math.min(n, items.length) }, async () => { while(i < items.length){ const k = i++; out[k] = await fn(items[k]); } })); return out; }
const slugs = name => {
  const base = name.toLowerCase().replace(/\(.*?\)/g, '').replace(/&/g, 'and').replace(/[^a-z0-9 ]/g, '').trim();
  const words = base.split(/\s+/).filter(w => !['and', 'the', 'co', 'company', 'group', 'partners', 'llp', 'inc', 'plc'].includes(w));
  return [...new Set([base.replace(/\s+/g, ''), words.join(''), words.join('-'), words[0]].filter(s => s && s.length > 2))];
};
const SIMPLE = { greenhouse:readGreenhouse, lever:readLever, ashby:readAshby, workable:readWorkable, smartrecruiters:readSmartRecruiters };
async function readBoard(src){
  if(src.type === 'greenhouse' && src.content) return readGreenhouseContent(src);
  if(SIMPLE[src.type]) return SIMPLE[src.type](src.board);
  if(src.type === 'workday') return readWorkday(src);
  if(src.type === 'oracle') return readOracle(src);
  if(src.type === 'sitemap') return readSitemap(src);
  if(src.type === 'coursera') return readCoursera(src);
  if(src.type === 'eightfold') return readEightfold(src);
  if(src.type === 'wpjson') return readWpJson(src);
  if(src.type === 'govappr') return readGovApprenticeships(src);
  if(src.type === 'json') return readJsonFeed(src);
  if(src.type === 'recruitee') return readRecruitee(src);
  if(src.type === 'bamboohr') return readBamboo(src);
  if(src.type === 'recsolu') return readRecsolu(src);
  if(src.type === 'greenhouse' && src.content) return readGreenhouseContent(src);
  if(src.type === 'jibe') return readJibe(src);
  if(src.type === 'pinpoint') return readPinpoint(src);
  if(SIMPLE[src.type] && src.board) return SIMPLE[src.type](src.board);
  throw new Error('unknown source type ' + src.type);
}
const boardKey = s => [s.type, s.board || s.host || s.url, s.site || ''].join(':');

/* ---------------------------------------------------------------- turn raw rows into openings */
async function toOpenings(rows, co, src){
  const out = []; let details = 0;
  for(const j of rows || []){
    const ct = cleanTitle(j.role); const role = ct.title; if(ct.opens && !j.opens && ct.opens !== 'soon') j.opens = ct.opens; if(ct.opens && (!j.live || j.live === 'check')) j.live = 'soon'; if(!role || HUB_ROLE.test(role) || JUNK_TITLE.test(role)) continue;
    if(!src.all && !isEarly(role)){ if(SCHOOLISH.test(role) && !EXCLUDE.test(role)) flag(j._co || co, role, j.link, 'Didn’t match the usual programme wording', j.location); continue; }
    if(EXCLUDE.test(role) && !j.progPage){ if(SCHOOLISH.test(role)) flag(j._co || co, role, j.link, 'Wording looked senior', j.location); continue; }   // senior roles, even on boards marked early-careers
    let location = j.location || src.location || '', text = j.text || '';
    const tc = role.match(/\b(London|Leeds|Manchester|Birmingham|Edinburgh|Glasgow|Bristol|Belfast|Cardiff|Newcastle|Nottingham|Sheffield|Liverpool|Reading|Cambridge|Oxford|Bournemouth|Northampton|Knutsford|Chester|Milton Keynes|Canary Wharf)\b/i);
    if(tc && (!j.location || !new RegExp(tc[1], 'i').test(j.location))) location = (tc[1] === 'Canary Wharf' ? 'Canary Wharf, London' : tc[1]) + ', United Kingdom';
    let region = j.region || regionOf(location);
    const needDetail = j.detail && details < (src.maxDetails || 40) && (!region || /\d+ locations/i.test(location) || !text);
    if(needDetail){
      details++;
      try{
        const d = await j.detail();
        if(typeof d === 'string') text = d; else if(d){ text = d.text || text; if(d.location) location = d.location; if(d.postedAt) j.postedAt = d.postedAt; }
        region = j.region || regionOf(location);
        await sleep(150);
      }catch(e){}
    }
    if(!region && /\d+ locations/i.test(location) && /london|\buk\b|united kingdom/i.test(role + ' ' + text.slice(0, 600))) region = 'London';
    if(!region && src.online) region = 'Online';
    if(!region){ if(SCHOOLISH.test(role + ' ' + text.slice(0, 800))) flag(j._co || co, role, j.link, location ? 'Location outside the UK or unclear: ' + location.slice(0, 60) : 'No location given', location); continue; }
    const programme = j.programme || src.programme || programmeOf(role);
    const ageGroup = src.age || j.ageGroup || ageOf(role) || ageOf(text.slice(0, 1500)) || src.ageDefault || '';
    const firm = j._co || co;
    const det = text ? detailsOf(text) : {};
    const o = {
      id:idOf(firm.company, role, j.link), company:firm.company, sector:firm.sector || src.sector || 'Other', sub:firm.sub || '',
      role, programme, roleType:src.roleType || roleTypeOf(role + ' ' + (j.course || '')) || roleTypeOf(firm.sector), ageGroup, location, region, link:j.link || '', info:j.info || '', exact:!!(j.exact || isDeep(j.link)), _prog:!!j.progPage,
      postedAt:(j.postedAt || '').replace('+', ''), postedApprox:/\+$/.test(j.postedAt || ''),
      deadline:j.deadline || det.deadline || '', opens:j.opens || det.opens || '', live:j.live || '',
      visa:j.visa || det.visa || '', notes:(j.notes && j.notes.length ? j.notes : det.notes || []).slice(0, 4),
      price:j.price || src.price || '', source:src.label || src.type,
    };
    if(programme === 'Apprenticeship'){ o.level = j.level || levelOf(role) || levelOf(text.slice(0, 2500)); if(j.wage) o.wage = j.wage; if(j.start) o.start = j.start; if(!o.ageGroup) o.ageGroup = '18+'; }
    o.track = src.track || trackOf(o);
    out.push(o);
  }
  return out;
}

/* ================================================================ main */
const T0 = Date.now(), minutesIn = () => (Date.now() - T0) / 60e3;
/* School work experience (Years 10–13) for every watched firm.
   Most UK firms run their school work-experience days through Uptree (J.P. Morgan's own page sends you there),
   so read Uptree's partner directory once, keep only the firms on the watchlist, and read each matched firm's
   page for its own event links. Nothing else on Uptree is collected. robots.txt is checked as for every page. */
const UPTREE = 'https://uptree.co/companies/';
const UPTREE_KNOWN = { 'J.P. Morgan':'jp-morgan', 'UBS':'ubs', 'PwC':'pwc', 'IBM':'ibm', 'A&O Shearman':'allen-and-overy' };
const nameMatch = (a, b) => { a = squash(a); b = squash(b); return !!a && !!b && (a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)))); };
async function uptreeSources(watch, cache){
  const c = cache.__uptree || {};
  if(!c.at || Date.now() - Date.parse(c.at) > 3 * 864e5 || !c.slugs){
    let links = [];
    try{ const b = await getBrowser(); if(b){ const pg = await openPage(b, UPTREE); try{ links = await grabLinks(pg.page); }finally{ await pg.page.close().catch(() => {}); } } }catch(e){}
    if(!links.length){ try{ links = (await htmlLinks(UPTREE)).links; }catch(e){} }
    const slugs = {}, others = {};
    for(const l of links){
      const m = String(l.h || '').match(/uptree\.co\/companies\/([a-z0-9-]+)\/?$/i); if(!m || m[1] === 'uptree') continue;
      const firm = watch.find(w => nameMatch(w.company, l.t) || nameMatch(w.company, m[1].replace(/-/g, ' ')));
      if(firm) slugs[firm.company] = m[1].toLowerCase();
      else { const n = cleanName(l.t) || deslugName(m[1]); if(n) others[n] = m[1].toLowerCase(); }   // names only: their own job boards are checked by discovery
    }
    if(links.length) cache.__uptree = { at:new Date().toISOString(), slugs, others };
    log({ company:'Uptree directory', type:'uptree', target:UPTREE, ok:links.length > 0, found:Object.keys(slugs).length, error:links.length ? '' : 'directory unreadable' });
  }
  const slugs = { ...UPTREE_KNOWN, ...((cache.__uptree || {}).slugs || {}) };
  return Object.entries(slugs).filter(([co]) => watch.some(w => w.company === co)).map(([co, slug]) => ({
    company:co, type:'links', url:UPTREE + slug + '/', linkPattern:`uptree\\.co/(events|opportunities)/${slug}/\\d+`, strictPattern:true, all:true,
    programme:'Insight / work experience', ageDefault:'16-18', track:'preuni', maxFollow:0, label:'Uptree (school work experience)',
  }));
}
const LIMITS = { api:+(process.env.API_MIN || 11), pages:+(process.env.PAGES_MIN || 26), guess:+(process.env.GUESS_MIN || 30) };
async function main(){
  const prev  = await read('data/openings.json', { openings:[], review:[], closed:[] });
  const cache = await read('data/ats-cache.json', {});
  const watch = (await read('data/watchlist.json', { companies:[] })).companies;
  const disc  = (await read('data/discovery.json', { companies:[] })).companies;
  const srcs  = (await read('data/sources.json', { sources:[] })).sources;
  try{ srcs.push(...await uptreeSources(watch, cache)); }catch(e){ log({ company:'Uptree directory', type:'uptree', target:UPTREE, ok:false, error:e.message }); }
  const discovered = cache.__discovered || [];   // firms the scanner found on its own (kept in ats-cache.json, which the workflow commits)
  const extraFirms = [...disc, ...discovered].filter((c, i, a) => a.findIndex(x => x.company === c.company) === i && !watch.some(w => w.company === c.company));
  const byName = Object.fromEntries([...extraFirms, ...watch].map(c => [c.company, c]));
  const onList = new Set(watch.map(c => c.company));
  const FIRM_KEYS = [...watch, ...extraFirms].map(c => [firmKey(c.company), c]).filter(([k]) => k.length >= 3).sort((x, y) => y[0].length - x[0].length);
  const companyOf = (name, src = {}) => byName[name] || { company:name, sector:src.sector || 'Access programmes', sub:src.sub || '' };

  const found = [];                // openings from the watchlist + sources
  const review = [];               // (kept for compatibility — auto-found firms now go straight into the tracker)
  const pageBoards = new Map();    // job boards spotted on pages we read (for discovering new firms)
  const okCompanies = new Set(), failedCompanies = new Set();
  const health = {};
  const note = (c, r) => { const h = health[c] || (health[c] = { ok:false, via:[], found:0, errors:[] }); if(r.ok){ h.ok = true; if(r.via && !h.via.includes(r.via)) h.via.push(r.via); h.found += r.found || 0; } else if(r.error) h.errors.push(r.error); };
  const doneBoards = new Set();

  async function runSource(src, sink = found){
    const co = companyOf(src.company, src);
    const key = boardKey(src); if(doneBoards.has(src.company + key)) return; doneBoards.add(src.company + key);
    try{
      let rows, extra = [];
      if(src.type === 'links' || src.type === 'programme'){
        const r = await scanPage(src); rows = r.items;
        if(src.type === 'links' && r.pageNotes && r.pageNotes.length) rows.forEach(x => { if(!x.notes || !x.notes.length) x.notes = r.pageNotes.slice(0, 2); });
        extra = r.ats.filter(b => !doneBoards.has(src.company + boardKey(b)));
        if(co.sector === 'Access programmes') for(const b of r.ats) pageBoards.set(boardKey(b), b);
      }else rows = await readBoard(src);
      if(rows == null) throw new Error('no job board here');
      if(src.type === 'govappr'){          // each vacancy has its own employer: match it to a watched firm where possible
        for(const r of rows){
          const k = firmKey(r.company);
          const hit = k.length >= 3 && FIRM_KEYS.find(([fk]) => fk === k || (fk.length >= 4 && (k.startsWith(fk + ' ') || fk.startsWith(k + ' '))));
          r._co = hit ? hit[1] : { company:r.company, sector:sectorGuess(r.company, r.role + ' ' + (r.course || '')), sub:'Apprenticeship employers' };
          okCompanies.add(r._co.company);
        }
      }
      const list = await toOpenings(rows, co, { ...src, all:src.all ?? (src.type === 'programme' || src.type === 'coursera' || !!src.linkPattern), label:src.label || ({ links:'firm’s own page', programme:'firm’s own page' }[src.type] || src.type) });
      sink.push(...list); okCompanies.add(co.company);
      note(co.company, { ok:true, via:src.label || src.type, found:list.length });
      log({ company:co.company, type:src.type, target:src.url || src.host || src.board, ok:true, found:list.length, raw:rows.length });
      for(const b of extra) await runSource({ ...b, company:src.company, label:b.type + ' (found on firm’s page)' }, sink);
    }catch(e){
      failedCompanies.add(co.company); note(co.company, { ok:false, error:e.message });
      log({ company:co.company, type:src.type, target:src.url || src.host || src.board, ok:false, error:e.message, robots:!!e.robots });
    }
  }

  // 1) explicit feeds & pages from data/sources.json (job systems first, then browser pages)
  const apiSrcs = srcs.filter(s => !['links', 'programme', 'discover'].includes(s.type)), pageSrcs = srcs.filter(s => ['links', 'programme'].includes(s.type));
  const rotA = Math.floor(Date.now() / 36e5) % Math.max(1, apiSrcs.length);
  await pool(apiSrcs.slice(rotA).concat(apiSrcs.slice(0, rotA)), 6, async s => {
    if(minutesIn() > LIMITS.api){ failedCompanies.add(s.company); log({ company:s.company, type:s.type, target:s.url || s.host || s.board, ok:false, error:'skipped this run (time budget) — kept last results' }); return; }
    await runSource(s);
  });
  // browser pages: 3 at a time, within a time budget so the whole scan fits GitHub's limit; anything skipped keeps its last results
  const rot = Math.floor(Date.now() / 36e5) % Math.max(1, pageSrcs.length);
  const ordered = pageSrcs.slice(rot).concat(pageSrcs.slice(0, rot));
  await pool(ordered, 5, async s => {
    if(minutesIn() > LIMITS.pages){ failedCompanies.add(s.company); log({ company:s.company, type:s.type, target:s.url, ok:false, error:'skipped this run (time budget) — kept last results' }); return; }
    await runSource(s);
  });
  if(browser){ await browser.close().catch(() => {}); browser = null; }

  // 2) watchlist firms with no explicit feed: remembered board → hints → guess the board name
  const covered = new Set(srcs.map(s => s.company));
  async function guessFirm(co, sink){
    if(minutesIn() > LIMITS.guess){ failedCompanies.add(co.company); return; }   // out of time: keep this firm's last results
    const tried = [], cached = cache[co.company];
    const tryOne = async (type, board) => { tried.push(type + ':' + board); try{ const rows = await SIMPLE[type](board); return rows ? { rows, via:type + ':' + board } : null; }catch(e){ return null; } };
    let hit = null;
    for(const s of co.sources || []) if(!hit && SIMPLE[s.type]) hit = await tryOne(s.type, s.board);
    if(!hit && cached?.via){ const [t, b] = cached.via.split(':'); if(SIMPLE[t]) hit = await tryOne(t, b); }
    for(const h of co.hints || []) if(!hit && SIMPLE[h.type]) hit = await tryOne(h.type, h.board);
    const recheck = !cached || !cached.checked || (Date.now() - Date.parse(cached.checked)) > 7 * 864e5;
    if(!hit && recheck) for(const b of slugs(co.company)) for(const t of Object.keys(SIMPLE)){ if(hit) break; const r = await tryOne(t, b); if(r && r.rows.length) hit = r; }
    cache[co.company] = { via:hit ? hit.via : null, checked:hit || recheck ? NOW_ISO : (cached?.checked || null) };
    if(!hit){ note(co.company, { ok:false, error:'no job board found yet' }); return; }
    const list = await toOpenings(hit.rows, co, { type:hit.via.split(':')[0], label:hit.via.split(':')[0] });
    sink.push(...list); okCompanies.add(co.company); note(co.company, { ok:true, via:hit.via.split(':')[0], found:list.length });
  }
  await pool(watch.filter(c => !covered.has(c.company)), 8, c => guessFirm(c, found));
  await pool(extraFirms, 8, async c => { const before = found.length; await guessFirm(c, found); for(let i = before; i < found.length; i++) found[i].auto = true; });

  // 2b) discover NEW firms: names on employer/partner pages + job boards linked from access-programme pages.
  //     Any firm whose board has UK early-careers roles goes straight into the tracker and into data/discovered.json.
  const known = new Set([...watch, ...extraFirms].map(c => norm(c.company)));
  const knownBoards = new Set([...srcs.map(boardKey), ...Object.entries(cache).filter(([k]) => k !== '__discovered').map(([, c]) => c && c.via).filter(Boolean)]);
  const cands = new Map();
  for(const s of srcs.filter(s => s.type === 'discover')){
    try{
      const r = await scanDiscover(s);
      for(const n of r.names) if(!known.has(norm(n))) cands.set(norm(n), { company:n, from:s.url });
      for(const b of r.ats) pageBoards.set(boardKey(b), b);
      log({ company:'(discovery)', type:'discover', target:s.url, ok:true, found:r.names.length + r.ats.length });
    }catch(e){ log({ company:'(discovery)', type:'discover', target:s.url, ok:false, error:e.message, robots:!!e.robots }); }
  }
  for(const [n, slug] of Object.entries((cache.__uptree || {}).others || {})) if(!known.has(norm(n)) && !cands.has(norm(n))) cands.set(norm(n), { company:n, from:UPTREE + slug + '/' });
  for(const b of pageBoards.values()) if(!knownBoards.has(boardKey(b)) && !knownBoards.has(b.type + ':' + b.board)) cands.set('board:' + boardKey(b), { board:b });
  if(browser){ await browser.close().catch(() => {}); browser = null; }
  const newFirms = [];
  let tries = 0;
  for(const c of cands.values()){
    if(tries >= 60 || minutesIn() > LIMITS.guess) break;
    const ck = 'disc:' + (c.company ? norm(c.company) : boardKey(c.board));
    const prevTry = cache[ck];
    if(prevTry && !prevTry.hit && (Date.now() - Date.parse(prevTry.checked || 0)) < 14 * 864e5) continue;   // re-check misses fortnightly
    tries++;
    try{
      let rows = null, via = null, name = c.company;
      if(c.board){ rows = await readBoard(c.board); via = c.board.type + ':' + (c.board.board || c.board.tenant || c.board.host); name = await boardName(c.board); }
      else for(const b of slugs(c.company)){ for(const t of Object.keys(SIMPLE)){ if(rows && rows.length) break; try{ const r = await SIMPLE[t](b); if(r && r.length){ rows = r; via = t + ':' + b; } }catch(e){} } if(rows && rows.length) break; }
      if(!name || known.has(norm(name))){ cache[ck] = { hit:false, checked:NOW_ISO }; continue; }
      const co = { company:name, sector:sectorGuess(name, (rows || []).map(r => r.role).join(' ')), sub:'Found automatically', auto:true };
      const list = rows ? await toOpenings(rows, co, { type:via.split(':')[0], label:via.split(':')[0] + ' (auto-found)' }) : [];
      cache[ck] = { hit:list.length > 0, checked:NOW_ISO, via };
      if(!list.length) continue;
      list.forEach(o => o.auto = true);
      found.push(...list); known.add(norm(name)); okCompanies.add(name);
      cache[name] = { via, checked:NOW_ISO };
      newFirms.push({ company:name, sector:co.sector, sub:co.sub, hints:[{ type:via.split(':')[0], board:via.split(':').slice(1).join(':') }], foundVia:c.from || 'job board linked from an access-programme page', firstSeen:TODAY });
      note(name, { ok:true, via:'auto-found', found:list.length });
      log({ company:name, type:'discover', target:via, ok:true, found:list.length, raw:rows.length });
    }catch(e){ cache[ck] = { hit:false, checked:NOW_ISO }; }
  }
  if(newFirms.length) cache.__discovered = [...discovered, ...newFirms];

  // 3) merge: one row per programme (same firm + same title), keep the richest record
  const titleKey = t => String(t).toLowerCase().replace(/\(opens in (a )?new (window|tab)\)/g, '').replace(/\b20\d\d(\/\d\d)?\b/g, ' ').replace(/programmes?|programs?/g, 'programme')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|and|of|uk|emea|europe)\b/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
  const cityKey = o => (String(o.location || '').split(/[,;·|]/)[0].toLowerCase().replace(/[^a-z]/g, '') || o.region || '');
  const merge = list => {
    const m = new Map();
    for(let o of list){
      const k = o.company + '|' + titleKey(o.role) + '|' + cityKey(o);
      let a = m.get(k);
      if(a && !isDeep(a.link) && isDeep(o.link)){ m.set(k, o); const g = a; a = o; o = g; if(!a.info) a.info = o.link; }   // keep the exact link
      if(!a) m.set(k, o);
      else for(const f of ['deadline', 'opens', 'live', 'visa', 'postedAt', 'price']) if(!a[f] && o[f]) a[f] = o[f];
      if(a && (!a.notes || !a.notes.length) && o.notes && o.notes.length) a.notes = o.notes;
    }
    const slugHit = o => { const ws = titleKey(o.role).split(' ').filter(w => w.length > 3); const u = String(o.link).toLowerCase(); return ws.filter(w => u.includes(w)).length; };
    const gen = new Map();
    for(const o of [...m.values()]){
      if(isDeep(o.link)) continue;
      const k = o.company + '|' + titleKey(o.role);
      const a = gen.get(k);
      if(!a){ gen.set(k, o); continue; }
      const keep = slugHit(o) > slugHit(a) ? o : a, lose = keep === o ? a : o;
      for(const f of ['deadline', 'opens', 'live', 'visa', 'postedAt', 'price']) if(!keep[f] && lose[f]) keep[f] = lose[f];
      gen.set(k, keep);
      for(const [mk, mv] of m) if(mv === lose) m.delete(mk);
    }
    const byLink = new Map();
    for(const o of m.values()){
      const k = isDeep(o.link) ? o.company + '|' + String(o.link).split('#')[0] + '|' + cityKey(o) : 'id|' + o.id + '|' + titleKey(o.role);   // only rows on the same specific page are the same opening
      const a = byLink.get(k);
      if(!a) byLink.set(k, o); else for(const f of ['deadline', 'opens', 'live', 'visa', 'postedAt', 'price']) if(!a[f] && o[f]) a[f] = o[f];
    }
    return [...byLink.values()];
  };
  /* a general programme page and the firm's exact posting for the same scheme → one row, exact link */
  const STOP_WORDS = /^(the|and|for|with|our|programme|programmes|program|programs|scheme|schemes|week|weeks|day|days|insight|insights|spring|summer|winter|internship|internships|intern|interns|placement|placements|graduate|graduates|analyst|analysts|london|uk|emea|europe|early|careers|career|student|students|year|first|work|experience|virtual|apprenticeship|apprenticeships|vacation|training|contract|off|cycle|industrial|opportunit(y|ies)|\d+)$/;
  const toExact = list => {
    const byCo = {};
    for(const o of list) (byCo[o.company] = byCo[o.company] || []).push(o);
    const drop = new Set();
    for(const rows of Object.values(byCo)){
      const exact = rows.filter(o => isDeep(o.link));
      for(const g of rows.filter(o => !isDeep(o.link))){
        if(exact.length && CATEGORY.test(g.role.trim()) && !g._prog){ drop.add(g); continue; }
        const k = kindOf(g.role); if(k < 0) continue;
        const words = t => new Set(String(t).toLowerCase().replace(/[^a-z ]+/g, ' ').split(' ').filter(w => w.length > 2 && !STOP_WORDS.test(w)));
        const gw = words(g.role);
        const twins = exact.filter(e => kindOf(e.role) === k && (!gw.size || [...gw].some(w => words(e.role).has(w))));   // same scheme (by name) anywhere in the UK
        if(!twins.length) continue;
        for(const e of twins){
          for(const f of ['deadline', 'opens', 'visa', 'live']) if(!e[f] && g[f]) e[f] = g[f];
          if((!e.notes || !e.notes.length) && g.notes && g.notes.length) e.notes = g.notes;
          if(!e.info) e.info = g.link;
        }
        drop.add(g);
      }
    }
    return list.filter(o => !drop.has(o));
  };
  let openings = toExact(merge(found)), reviewList = toExact(merge(review));
  for(const o of [...openings, ...reviewList]) delete o._prog;

  // 4) first-seen times, and keep what we couldn't check this time
  const prevAll = [...(prev.openings || []), ...(prev.review || [])];
  const firstSeen = Object.fromEntries(prevAll.map(o => [o.id, o.detected || (o.posted ? o.posted + 'T00:00:00Z' : null)]));
  const stamp = o => { o.detected = firstSeen[o.id] || NOW_ISO; o.posted = o.detected.slice(0, 10); return o; };
  openings.forEach(stamp); reviewList.forEach(stamp);
  const ids = new Set(openings.map(o => o.id));
  const carried = (prev.openings || []).filter(o => !ids.has(o.id) && failedCompanies.has(o.company) && !HUB_ROLE.test(o.role) && !JUNK_TITLE.test(o.role) && !NON_UK_URL.test(o.link || '')
      && !(EXCLUDE.test(o.role) && !o._prog) && sameFirmLink(o.link, o.company, '') && locationFor(o.link, '', 'x') !== null)
    .map(o => ({ ...o, stale:true, exact:!!(o.exact || isDeep(o.link)) }));
  openings.push(...carried);

  // 5) recently closed: gone from a firm we could check → closed today (kept 120 days)
  const nowIds = new Set(openings.map(o => o.id));
  const closedNow = (prev.openings || []).filter(o => !nowIds.has(o.id) && okCompanies.has(o.company) && !failedCompanies.has(o.company)).map(o => ({ id:o.id, company:o.company, role:o.role, programme:o.programme, link:o.link, detected:o.detected, closedOn:TODAY }));
  const closed = [...closedNow, ...(prev.closed || []).filter(c => !nowIds.has(c.id) && (Date.now() - Date.parse(c.closedOn)) < 120 * 864e5)]
    .filter((c, i, a) => a.findIndex(x => x.id === c.id) === i);

  // 6) alerts: new openings for school students (ages 14–18, not apprenticeships) → data/alert.md,
  //    which the workflow turns into a GitHub issue (GitHub emails the repo owner). The first run only records what exists.
  const forMe = o => !o.stale && ['14-16', '16-18'].includes(o.ageGroup) && o.programme !== 'Apprenticeship';
  const firstAlertRun = !Array.isArray(cache.__alerted);
  const alerted = new Set(cache.__alerted || []);
  const fresh = openings.filter(o => forMe(o) && !alerted.has(o.id));
  fresh.forEach(o => alerted.add(o.id));
  cache.__alerted = [...alerted].filter(id => openings.some(o => o.id === id) || (prev.openings || []).some(o => o.id === id)).slice(-3000);
  // flagged near-misses: one row per firm + role, skip anything that made it into the tracker anyway
  const inTracker = new Set(openings.map(o => o.company + '|' + o.role.toLowerCase()));
  const prevFlag = Object.fromEntries(((prev.flagged || {}).items || []).map(f => [f.id, f.detected]));
  const flagItems = FLAGGED.filter((f, i, a) => !inTracker.has(f.company + '|' + f.role.toLowerCase()) && a.findIndex(x => x.company === f.company && x.role === f.role) === i)
    .map(f => { const id = 'f:' + idOf(f.company, f.role, f.link); return { id, ...f, detected:prevFlag[id] || NOW_ISO }; });
  const flaggedSeen = new Set(cache.__flagAlerted || []);
  const freshFlags = firstAlertRun || !Array.isArray(cache.__flagAlerted) ? [] : flagItems.filter(f => !flaggedSeen.has(f.id));
  flagItems.forEach(f => flaggedSeen.add(f.id));
  cache.__flagAlerted = [...flaggedSeen].slice(-3000);
  const onTracker = new Set([...watch, ...extraFirms, ...newFirms].map(c => norm(c.company)));
  const flagFirms = Object.entries((cache.__uptree || {}).others || {}).filter(([n]) => !onTracker.has(norm(n)))
    .map(([n, slug]) => ({ company:n, sector:sectorGuess(n), link:UPTREE + slug + '/', why:'Runs school work experience (listed on Uptree)' })).sort((a, b) => a.company.localeCompare(b.company));
  const alertMd = firstAlertRun || (!fresh.length && !freshFlags.length) ? '' :
    (fresh.length ? `${fresh.length} new opening${fresh.length > 1 ? 's' : ''} for school students:\n\n` +
    fresh.map(o => `- **${o.company}** – ${o.role} (${o.programme}, ages ${o.ageGroup}, ${o.region || o.location})${o.deadline ? ' · closes ' + o.deadline : ''}\n  ${o.link}`).join('\n') + '\n\n' : '') +
    (freshFlags.length ? `${freshFlags.length} flagged (didn't meet the tracker's rules, but worth a look):\n\n` +
    freshFlags.map(f => `- **${f.company}** – ${f.role} (${f.reason})\n  ${f.link}`).join('\n') + '\n\n' : '') +
    `All openings: https://aarivfinance.github.io/Supercurricular-Tracker-V2/#openings\n`;
  await writeFile('data/alert.md', alertMd);
  if(alertMd) console.log(`  alert: ${fresh.length} new school-age openings`);

  const out = {
    updated:NOW_ISO,
    watchlist:[...watch.map(c => ({ company:c.company, sector:c.sector, sub:c.sub, addedByClaude:!!c.addedByClaude })), ...extraFirms.map(c => ({ company:c.company, sector:c.sector, sub:c.sub || 'Found automatically', auto:true }))],
    took:Math.round(minutesIn() * 10) / 10,
    health, openings, review:reviewList, closed, flagged:{ items:flagItems, firms:flagFirms }, log:LOG,
    audit:{ specific:openings.filter(o => o.exact).length, general:openings.filter(o => !o.exact).map(o => ({ company:o.company, role:o.role, link:o.link })) },
  };
  await writeFile('data/openings.json', JSON.stringify(out, null, 1));
  await writeFile('data/ats-cache.json', JSON.stringify(cache, null, 1));
  const byTrack = t => openings.filter(o => o.track === t).length;
  console.log(`  specific application links: ${openings.filter(o => o.exact).length} · programme/general pages: ${openings.filter(o => !o.exact).length}`);
  console.log(`\n✓ ${openings.length} UK openings (${byTrack('uni')} internships & spring weeks · ${byTrack('appr')} apprenticeships · ${byTrack('preuni')} pre-uni · ${byTrack('opps')} opportunities) · ${reviewList.length} for review · ${closedNow.length} closed since last scan`);
  console.log(`  firms with openings found: ${new Set(openings.map(o => o.company)).size} · sources failing: ${LOG.filter(l => !l.ok).length}`);
}

if(import.meta.url === pathToFileURL(process.argv[1] || '').href){
  const hardStop = setTimeout(() => { console.error('✗ scan took too long — stopping'); process.exit(1); }, +(process.env.SCAN_LIMIT_MIN || 34) * 60e3);
  try{ await main(); }
  finally{ clearTimeout(hardStop); if(browser) await browser.close().catch(() => {}); }
  process.exit(0);   // don't let a stray browser handle keep the job alive
}
