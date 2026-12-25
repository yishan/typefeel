import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import baseCorpus from '../data/passages.json' with { type: 'json' };
import { buildProgressiveFamily, ingestCorpus } from '../packages/practice/src/corpus-ingest.js';
import { measure } from '../packages/practice/src/text-policy.js';
import { validateCorpusBundle } from '../packages/practice/src/corpus-validator.js';

const sampleEn = [
  'The neighborhood observatory opened its copper dome just after sunset while the autumn wind cooled the hill.',
  'Families carried folding chairs along the gravel path and waited quietly for the telescope operator to finish aligning the primary mirror.',
  'A volunteer handed out simple star charts printed on thick cream paper so children could trace the winter constellations without squinting at bright screens.',
  'As the western horizon faded from amber to deep slate, Jupiter appeared clearly above the pine ridge with four tiny moons lined up beside it.',
  'Everyone took turns leaning gently toward the eyepiece without bumping the heavy tripod legs on the wooden platform.',
  'Half an hour later, thin high clouds drifted across the valley, turning the bright moon into a soft silver ring that shimmered behind the mist.',
  'Instead of packing up early, the guide pointed a dim red flashlight at the eastern sky and explained how maritime navigators once estimated latitude during long ocean crossings.',
  'By nine o clock, thermos flasks were opened and warm ginger tea passed from bench to bench while neighbors compared what they had spotted through the lens.',
  'When the dome finally rotated shut, people walked back down toward the streetlamps talking about returning again during the next clear meteor shower.',
].join(' ');

const sampleZh = [
  '秋天傍晚的社区天文台在日落之后缓缓打开了铜色圆顶，微凉的晚风吹过山坡上的石阶。',
  '附近的居民带着折叠布椅沿着碎石小路走上平台，安静地等待工作人员校准主镜角度并调好焦距。',
  '一位志愿者把印着四季星图的厚纸卡发给路过的小朋友，好让大家不用盯着刺眼的手机屏幕就能辨认星座方位。',
  '当西边天空的余晖慢慢褪成深蓝色时，明亮的木星率先出现在松林上方，旁边整齐地排列着四颗清晰的小卫星。',
  '大家排成一列轮流凑近目镜观察，脚步都放得很轻，生怕不小心碰歪了木制地板上的沉重三脚架。',
  '大约过了半小时，山谷里飘来几缕薄薄的高云，让洁白的月亮在薄雾后面泛出一圈柔和的银边。',
  '讲解员并没有急着宣布结束，而是打开微弱的红光手电筒指向东方天际，细致讲述古代水手在远洋航行时如何依靠北极星判断航向。',
  '快到九点的时候，人们打开随身带来的保温壶，一边传递热腾腾的姜茶，一边分享刚才各自在镜筒里看到的环形山细节。',
  '等圆顶重新闭合以后，散步下山的邻居们还在路灯下热烈约定着下个月流星雨夜再来山顶相聚。',
].join('');

const sampleYue = [
  '秋夜黃昏嘅社區天文台喺日落之後慢慢打開銅色圓頂，清涼嘅晚風吹過山坡上邊嘅石梯級。',
  '附近街坊拎住摺疊布櫈沿住碎石小路行上平台，靜靜地等工作人員校準主鏡角度同埋調好焦距。',
  '有位義工將印住四季星圖嘅厚紙卡派俾經過嘅小朋友，等大家唔使成日望住刺眼嘅手機螢幕都可以搵到星座位置。',
  '當西邊天際嘅餘暉慢慢變成深藍色嘅時候，最光亮嘅木星率先出現喺松樹林頂頭，隔籬仲整齊咁排住四粒細細粒嘅衛星。',
  '大家排好隊輪流埋去目鏡度睇風景，行路都特別輕手輕腳，驚唔小心撞歪咗木地板上面嗰個重磅三腳架。',
  '大約過咗半個鐘，山谷嗰邊飄來幾片薄雲，令原本好圓嘅月亮喺薄霧後面透出一圈柔和嘅銀邊。',
  '講解員並冇急住收工，而係打開微弱嘅紅光電筒指住東邊天空，同大家傾起以前水手出海點樣睇住北極星判斷方向。',
  '差唔多九點鐘，街坊打開帶嚟嘅保溫壺，一邊分享熱辣辣嘅薑茶，一邊傾返頭先喺鏡頭入面見到嘅月球紋理。',
  '等到圓頂重新關埋之後，行落山返屋企嘅鄰居仲喺街燈下面約好下個月流星雨再一齊嚟呢度睇星。',
].join('');

test('buildProgressiveFamily produces valid 3-tier families for en, zh, and yue', () => {
  for (const [language, text] of [['en', sampleEn], ['zh', sampleZh], ['yue', sampleYue]]) {
    // Feed dirty ASCII quotes & zero-width space to verify canonical cleaning
    const dirty = `\u200b${text.replace(/。/g, '。')}`;
    const res = buildProgressiveFamily(dirty, { language, topic: 'astronomy', familyIndex: 7 });
    assert.equal(res.valid, true, `${language} failed: ${res.reason}`);
    assert.equal(res.family, `${language}-astronomy-07`);
    assert.equal(res.entries.length, 3);
    const [shortE, medE, longE] = res.entries;
    assert.equal(shortE.id, `${language}-astronomy-07`);
    assert.equal(medE.id, `${language}-astronomy-07-medium`);
    assert.equal(longE.id, `${language}-astronomy-07-long`);
    assert.ok(medE.text.startsWith(shortE.text), `${language} medium must start with short`);
    assert.ok(longE.text.startsWith(medE.text), `${language} long must start with medium`);
  }

  // Rejects short or empty input cleanly
  assert.equal(buildProgressiveFamily('', { language: 'zh' }).reason, 'empty_text');
  assert.equal(buildProgressiveFamily('Too short.', { language: 'en' }).reason, 'insufficient_length');
  assert.equal(buildProgressiveFamily(sampleZh, { language: 'klingon' }).reason, 'invalid_language');
});

test('ingestCorpus handles raw prose, Markdown, explicit families, duplicates, and merging with data/passages.json', () => {
  const markdownDoc = `# Observatory Evening\n\n\`\`\`js\nconst secret = "skip_code";\n\`\`\`\n\n${sampleEn}\n\n# Extra Note\n\nToo short note.`;

  const yueBuilt = buildProgressiveFamily(sampleYue, { language: 'yue', topic: 'sky', familyIndex: 1 });
  assert.equal(yueBuilt.valid, true);

  const inputs = [
    { markdown: markdownDoc, language: 'auto', topic: 'science' },
    { text: sampleZh, topic: 'community' }, // uses defaultLanguage ('zh')
    {
      language: 'yue',
      topic: 'sky',
      short: yueBuilt.entries[0].text,
      medium: yueBuilt.entries[1].text,
      long: yueBuilt.entries[2].text,
    },
    // Duplicate of sampleZh should be skipped cleanly
    { text: sampleZh, language: 'zh', topic: 'dup' },
    // Explicit pre-built single entry with distinct prose and unique ID
    {
      id: 'zh-single-01',
      language: 'zh',
      topic: 'harbor',
      family: 'zh-single-01',
      length: 'short',
      text: '清晨的港口码头上停着几艘刚卸完货物的白色渔船。海风带着淡淡的咸味吹过防波堤，早起的渔民正忙着整理湿漉漉的渔网和竹筐。不远处的小面馆亮起温暖的灯光，锅里的热汤冒着白汽，引来几个刚下夜班的工人坐下来吃一碗热乎乎的早餐。',
    },
  ];

  const merged = ingestCorpus(inputs, {
    baseBundle: baseCorpus,
    defaultLanguage: 'zh',
    defaultTopic: 'notes',
    revision: 4,
  });

  assert.equal(merged.valid, true, merged.errors.join('; '));
  assert.equal(merged.bundle.revision, 4);
  // Expect 3 (en) + 3 (zh) + 3 (yue) + 1 (single zh entry) = 10 added entries
  assert.equal(merged.addedEntries.length, 10);
  assert.equal(merged.bundle.entries.length, baseCorpus.entries.length + 10);
  assert.ok(merged.skipped.some(item => item.reason === 'near_duplicate'));
  assert.ok(merged.skipped.some(item => item.reason === 'insufficient_length'));

  // Confirm shared validator accepts the merged bundle with progression checks too
  const validatorCheck = validateCorpusBundle(merged.bundle, { checkProgression: true });
  assert.equal(validatorCheck.valid, true, validatorCheck.errors.join('; '));

  // Verify Measure checks on generated entries
  for (const entry of merged.addedEntries) {
    assert.ok(measure(entry.text, entry.language) >= 40);
  }
});

test('scripts/ingest-corpus.mjs CLI validates and merges files in dry-run mode', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'typefeel-ingest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const inputPath = join(dir, 'notes.md');
  await writeFile(inputPath, `# Night Sky\n\n${sampleZh}\n`, 'utf8');

  const res = spawnSync(
    process.execPath,
    ['scripts/ingest-corpus.mjs', inputPath, '--merge', '--language', 'zh', '--topic', 'sky', '--revision', '5', '--dry-run'],
    { encoding: 'utf8' }
  );

  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /Added: 3 entries \(291 total\)/);
  assert.match(res.stdout, /Dry run complete/);
});
