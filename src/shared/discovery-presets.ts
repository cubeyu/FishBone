import type { DiscoveryCategory, DiscoveryChart, DiscoveryField, DiscoveryItem, DiscoveryParser, DiscoveryRequest, DiscoveryRule, DiscoveryTab, DiscoveryTabKind } from './discovery'
import { buildRequestPlan, matchLink, normalizeRule, parseResponse, readMapped } from './discovery-engine'
import { defaultDiscoveryPage } from './discovery-page'
import { APP_STORE_PINNED_COUNTRIES, APP_STORE_STOREFRONTS, storefrontOf } from './appstore-storefronts'
import { discoveryParamDefaults, paramVariables, resolveDiscoveryParams } from './discovery-params'
export { discoveryParamDefaults } from './discovery-params'

type Scope = 'base' | 'charts' | 'categories' | 'tabs'
const field = (key: string, path = key, required = false, type: DiscoveryField['type'] = 'string', fallback = '', extra: Partial<DiscoveryField> = {}): DiscoveryField => ({ key, path, required, type, fallback, ...extra })
const parser = (root: string, ...fields: DiscoveryField[]): DiscoveryParser => ({ root, fields })
const get = (path: string, query: Record<string, unknown> = {}): DiscoveryRequest => ({ method: 'GET', path, query })
const repoPage = (path: string, query: Record<string, string> = {}): DiscoveryRequest => ({
  ...get(path, { ...query, page: '{page}', per_page: '{limit}' }),
  pagination: { kind: 'link', pageKey: 'page', sizeKey: 'per_page', size: 12 },
})
const tab = (label: string, kind: DiscoveryTabKind, request?: DiscoveryRequest, mapping?: DiscoveryParser): DiscoveryTab => ({
  label, kind, enabled: true, path: request?.path || '', field: '', request, parser: mapping,
})
const chart = (label: string, mode: DiscoveryChart['mode'], request: DiscoveryRequest, mapping?: DiscoveryParser, apiDomain?: string): DiscoveryChart => ({
  label, mode, enabled: true, limit: 100, path: request.path, request, parser: mapping, apiDomain,
})
const keyedChart = (key: string, chart: DiscoveryChart): DiscoveryChart => ({ ...chart, chartKey: key })
const category = (label: string, value = label, key = 'category', param = value): DiscoveryCategory => ({ label, field: key, value, param, enabled: true })
const chartCategories = (charts: DiscoveryChart[], categories: DiscoveryCategory[]): DiscoveryCategory[] =>
  charts.flatMap(chart => categories.map(row => ({ ...row, chart: chart.label })))
const repositoryFields = () => [field('id', 'id', true), field('title', 'full_name', true), field('author', 'owner.login', true), field('metric', 'stargazers_count', true, 'number'), field('lang', 'language'), field('description'), field('url', 'html_url'), field('forks', 'forks_count', false, 'number')]
const xhsNoteParser = (): DiscoveryParser => ({
  root: 'data.items', dedupeKey: 'id', filter: { path: 'model_type', op: 'equals', value: 'note' },
  fields: [
    field('id', 'id', true, 'string', '', { fallbackPaths: ['note_card.note_id', 'note_card.noteId'] }),
    field('title', 'note_card.title', true, 'string', '未命名笔记', { fallbackPaths: ['note_card.display_title'] }),
    field('author', 'note_card.user.nickname', false, 'string', '', { fallbackPaths: ['note_card.user.nick_name', 'note_card.user.nickName'] }),
    field('authorAvatar', 'note_card.user.avatar', false, 'string', '', { fallbackPaths: ['note_card.user.avatar_url', 'note_card.user.avatarUrl'] }),
    field('metric', 'note_card.interact_info.liked_count', false, 'string', '', { fallbackPaths: ['note_card.interact_info.likedCount'] }),
    field('category', 'note_card.type', false, 'string', '', { transform: 'enum', argument: 'normal=图文,video=视频' }),
    field('description', 'note_card.desc'),
    field('iconUrl', 'note_card.cover.url_default', false, 'string', '', { fallbackPaths: ['note_card.cover.url_pre', 'note_card.cover.url', 'note_card.cover.info_list[1].url', 'note_card.cover.info_list[0].url', 'note_card.image_list[0].url_default'] }),
    field('collected', 'note_card.interact_info.collected_count', false, 'string', '', { fallbackPaths: ['note_card.interact_info.collectedCount'], label: '收藏' }),
    field('comments', 'note_card.interact_info.comment_count', false, 'string', '', { fallbackPaths: ['note_card.interact_info.commentCount'], label: '评论' }),
  ],
  sample: { data: { items: [{ id: '67fca12045', model_type: 'note', xsec_source: 'pc_search', note_card: { type: 'normal', title: '如何搭建自己的设计素材库', display_title: '如何搭建自己的设计素材库', desc: '把零散的灵感变成可以随时查找的参考。', user: { nickname: '示例作者', avatar: 'https://sns-avatar-qc.xhscdn.com/sample/avatar.webp' }, interact_info: { liked_count: '1203', collected_count: '348', comment_count: '12' }, cover: { url_default: 'http://sns-webpic-qc.xhscdn.com/sample/cover.webp' } } }] } },
})
const xhsFeedRequest = (): DiscoveryRequest => ({ method: 'POST', path: '/api/sns/web/v1/feed', body: { source_note_id: '{id}', image_formats: ['jpg', 'webp', 'avif'], extra: { need_body_topic: 1 }, xsec_source: '{detail.xsec_source}', xsec_token: '{detail.xsec_token}' } })
const xhsHomefeedRequest = (): DiscoveryRequest => ({
  method: 'POST', path: '/api/sns/web/v1/homefeed',
  body: { cursor_score: '{cursor}', num: '{limit}', refresh_type: '{refreshType}', note_index: 0, unread_begin_note_id: '', unread_end_note_id: '', unread_note_count: 0, category: 'homefeed_recommend', search_key: '', need_num: '{limit}', image_formats: ['jpg', 'webp', 'avif'], need_filter_image: false },
  pagination: { kind: 'cursor', pageKey: 'cursor_score', sizeKey: 'num', size: 20, nextPath: 'data.cursor_score' },
})
const xhsSearchRequest = (): DiscoveryRequest => ({
  method: 'POST', path: '/api/sns/web/v1/search/notes',
  body: { keyword: '{keyword}', page: '{page}', page_size: '{limit}', search_id: '{searchId}', sort: '{sort}', note_type: '{noteType}', ext_flags: [], geo: '', image_formats: ['jpg', 'webp', 'avif'] },
  pagination: { kind: 'page', pageKey: 'page', sizeKey: 'page_size', size: 20, nextPath: 'data.has_more' },
})
const xhsCommentRequest = (): DiscoveryRequest => ({ method: 'GET', path: '/api/sns/web/v2/comment/page', query: { note_id: '{id}', cursor: '', top_comment_id: '', xsec_token: '{detail.xsec_token}' } })
const xhsOwnNotesRequest = (path: string): DiscoveryRequest => ({
  method: 'GET', path, query: { cursor: '{cursor}', num: '{limit}' },
  // XHS ignores num as a strict page size (observed 10 items/page); use 10 so the item cap matches real paging.
  pagination: { kind: 'cursor', pageKey: 'cursor', sizeKey: 'num', size: 10, nextPath: 'data.cursor' },
})
const xhsBoardsRequest = (): DiscoveryRequest => ({
  method: 'GET', path: '/api/sns/web/v1/board/user',
  query: { page: '{page}', num: '{limit}' },
  pagination: { kind: 'page', pageKey: 'page', sizeKey: 'num', size: 30 },
})
const xhsArticleParser = (): DiscoveryParser => ({
  root: 'data.items[0].note_card',
  fields: [
    field('title', 'title', false, 'string'),
    field('content', 'desc'),
    field('author', 'user.nickname', false, 'string', '', { fallbackPaths: ['user.nick_name', 'user.nickName'] }),
    field('authorAvatar', 'user.avatar', false, 'string', '', { fallbackPaths: ['user.avatar_url', 'user.avatarUrl'] }),
    field('date', 'time', false, 'string', '', { transform: 'date', argument: 'YYYY-MM-DD HH:mm' }),
    field('location', 'ip_location', false, 'string', '', { label: 'IP 属地' }),
    field('tags', 'tag_list', false, 'list', '', { label: '话题' }),
    field('likes', 'interact_info.liked_count', false, 'string', '', { fallbackPaths: ['interact_info.likedCount'], label: '赞' }),
    field('collects', 'interact_info.collected_count', false, 'string', '', { fallbackPaths: ['interact_info.collectedCount'], label: '收藏' }),
    field('comments', 'interact_info.comment_count', false, 'string', '', { fallbackPaths: ['interact_info.commentCount'], label: '评论' }),
    field('shares', 'interact_info.share_count', false, 'string', '', { fallbackPaths: ['interact_info.shareCount'], label: '分享' }),
    field('images', 'image_list', false, 'json'),
    field('video', 'video.media.stream.h264[0].master_url', false, 'string', '', { fallbackPaths: ['video.media.stream.h264[0].masterUrl', 'video.media.stream.h265[0].master_url', 'video.media.stream.h265[0].masterUrl', 'video.media.stream.av1[0].master_url', 'video.media.stream.av1[0].masterUrl', 'video.media.stream.h266[0].master_url', 'video.media.stream.h266[0].masterUrl', 'video.media.url'] }),
    field('videoStreams', 'video.media.stream', false, 'json'),
    field('poster', 'cover.url_default', false, 'string', '', { fallbackPaths: ['cover.url_pre', 'cover.url', 'image_list[0].url_default', 'image_list[0].url_pre'] }),
    field('duration', 'video.capa.duration', false, 'number'),
    field('type', 'type', false, 'string'),
  ],
  sample: { data: { items: [{ note_card: { type: 'video', title: '示例视频笔记', desc: '示例正文：把零散的灵感整理成可检索的素材库。', ip_location: '上海', time: 1767225600000, user: { nickname: '示例作者', avatar: 'https://sns-avatar-qc.xhscdn.com/sample/avatar.webp' }, interact_info: { liked_count: '1203', collected_count: '348', comment_count: '12', share_count: '7' }, tag_list: [{ name: '设计' }, { name: '素材库' }], cover: { url_default: 'http://sns-webpic-qc.xhscdn.com/sample/cover.webp' }, image_list: [{ url_default: 'http://sns-webpic-qc.xhscdn.com/sample/1.webp', width: 1181, height: 1575 }], video: { capa: { duration: 40 }, media: { stream: { h264: [{ master_url: 'http://sns-video-qc.xhscdn.com/sample/video.mp4', width: 720, height: 1324, duration: 40292 }] } } } } }] } },
})
const xhsAccountNoteParser = (): DiscoveryParser => ({
  root: 'data.notes', dedupeKey: 'note_id',
  fields: [
    field('id', 'note_id', true),
    field('title', 'display_title', true, 'string', '未命名笔记'),
    field('author', 'user.nickname', false, 'string', '', { fallbackPaths: ['user.nick_name'] }),
    field('authorAvatar', 'user.avatar'),
    field('metric', 'interact_info.liked_count', false, 'string', '', { fallbackPaths: ['interact_info.likedCount'], label: '赞' }),
    field('category', 'type', false, 'string', '', { transform: 'enum', argument: 'normal=图文,video=视频' }),
    field('iconUrl', 'cover.url', false, 'string', '', { fallbackPaths: ['cover.info_list[0].url', 'cover.url_default'] }),
    field('collected', 'interact_info.collected_count', false, 'string', '', { label: '收藏' }),
    field('comments', 'interact_info.comment_count', false, 'string', '', { label: '评论' }),
    field('shares', 'interact_info.share_count', false, 'string', '', { label: '分享' }),
  ],
  sample: { data: { notes: [{ note_id: '67fca12045', display_title: '我的收藏示例', type: 'normal', xsec_token: 'sample', xsec_source: 'pc_note', user: { user_id: 'u1', nickname: '示例作者', avatar: 'https://sns-avatar-qc.xhscdn.com/sample/avatar.webp' }, interact_info: { liked_count: '1203', collected_count: '348', comment_count: '12', share_count: '7' }, cover: { url: 'http://sns-webpic-qc.xhscdn.com/sample/cover.webp', width: 360, height: 480 } }], cursor: '', has_more: false } },
})
const xhsBoardParser = (): DiscoveryParser => ({
  root: 'data.boards', dedupeKey: 'id',
  fields: [
    field('id', 'id', true),
    field('title', 'name', true, 'string', '未命名专辑'),
    field('author', 'user.nickname', false, 'string', '', { fallbackPaths: ['user.nick_name'] }),
    field('authorAvatar', 'user.images', false, 'string', '', { fallbackPaths: ['user.avatar'] }),
    field('metric', 'total', false, 'number'),
    field('description', 'desc'),
    field('iconUrl', 'images[0]', false, 'string', '', { fallbackPaths: ['image', 'imageb[0]'] }),
    field('albumId', 'id', false, 'string'),
    field('albumCount', 'total', false, 'number', '', { label: '笔记数' }),
  ],
  sample: { data: { boards: [{ id: '66687da8000000001703e630', name: '我的专辑示例', desc: '示例专辑', total: 12, images: ['http://sns-na-i1.xhscdn.com/sample/album.webp'], user: { userid: 'u1', nickname: '示例作者', images: 'https://sns-avatar-qc.xhscdn.com/sample/avatar.webp' } }], board_count: 1 } },
})
const xhsCommentsParser = (): DiscoveryParser => ({
  root: 'data.comments',
  fields: [field('content', 'content', true), field('author', 'user_info.nickname', false, 'string', '', { fallbackPaths: ['user.nickname', 'user_info.nick_name'] }), field('stars', 'like_count', false, 'string', '', { fallbackPaths: ['likeCount'] }), field('date', 'create_time', false, 'string', '', { transform: 'date' })],
  sample: { data: { comments: [{ id: 'c1', content: '示例评论', user_info: { nickname: '评论者' }, like_count: '3', create_time: 1767139200 }] } },
})
const xhsAuthorParser = (): DiscoveryParser => ({ ...parser('note_card.user', field('author', 'nickname', true), field('description', 'desc'), field('id', 'user_id', false, 'string', '', { fallbackPaths: ['userId'] })), sample: { note_card: { user: { nickname: '示例作者', desc: '设计博主', user_id: 'u1' } } } })
const repoSample = { id: 1296269, name: 'Hello-World', full_name: 'octocat/Hello-World', owner: { login: 'octocat' }, stargazers_count: 4093, forks_count: 8141, description: 'My first repository on GitHub!', language: null, html_url: 'https://github.com/octocat/Hello-World' }
const ghBase = '/repos/{owner}/{repo}'
const ghSearch = '/search/repositories'
const issueParser: DiscoveryParser = {
  ...parser('$', { ...field('id', 'number', true), label: '议题编号' }, field('title', 'title', true), field('category', 'labels[0].name', false, 'string', 'Issue'), { ...field('count', 'comments', false, 'number'), label: '评论数' }, field('date', 'created_at')),
  filter: { path: 'pull_request', op: 'missing', value: '' }, dedupeKey: 'id',
}
const releaseParser = parser('$', field('version', 'tag_name', true), field('date', 'published_at'), field('notes', 'body'))
const readmeParser = parser('$', { ...field('description', 'content', true), transform: 'base64' })
/** Fixtures are strictly for the rule editor. The discovery library is populated by saved objects only. */
export function discoveryPresets(): DiscoveryRule[] {
  const base = { version: '1.0.0', enabled: true, interval: 'manual', recipeVersion: 2 }
  const appleFeedParser = () => ({ ...parser('feed.results', field('id','id',true), field('title','name',true), field('author','artistName'), field('category','genres[0].name'), field('releaseDate','releaseDate'), field('url','url')), sample: { feed: { results: [{ id:'6448311069', name:'ChatGPT', artistName:'OpenAI', genres:[{ name:'Productivity' }], releaseDate:'2026-01-02', url:'https://apps.apple.com/us/app/chatgpt/id6448311069' }] } } })
  const appleLegacyParser = () => ({ ...parser('feed.entry', field('id','id.attributes.im:id',true), field('title','im:name.label',true), field('author','im:artist.label'), field('category','category.attributes.label'), field('releaseDate','im:releaseDate.label'), field('url','link[0].attributes.href')), sample: { feed: { entry: [{ 'im:name':{ label:'ChatGPT' }, 'im:artist':{ label:'OpenAI' }, id:{ attributes:{ 'im:id':'6448311069' } }, category:{ attributes:{ label:'Productivity' } }, 'im:releaseDate':{ label:'2026-01-02T00:00:00-07:00' }, link:[{ attributes:{ rel:'alternate', href:'https://apps.apple.com/us/app/chatgpt/id6448311069' } }] }] } } })
  const appleCharts = [keyedChart('top-free', chart('免费榜','free',get('/api/v2/{country}/apps/top-free/100/apps.json'),appleFeedParser(),'rss.marketingtools.apple.com')),keyedChart('top-paid', chart('付费榜','paid',get('/api/v2/{country}/apps/top-paid/100/apps.json'),appleFeedParser(),'rss.marketingtools.apple.com')),keyedChart('top-grossing', chart('畅销榜','count',get('/{country}/rss/topgrossingapplications/limit=100/json'),appleLegacyParser(),'itunes.apple.com'))]
  const appleCategories = [['效率','Productivity','6007'],['工具','Utilities','6002'],['娱乐','Entertainment','6016'],['摄影与录像','Photo & Video','6008'],['教育','Education','6017'],['游戏','Games','6014'],['图形与设计','Graphics & Design','6027']].map(([label,value,param])=>category(label,value,'category',param))
  const applePinned = new Set<string>(APP_STORE_PINNED_COUNTRIES)
  const appleCountryParam = {
    name:'country', label:'国家/地区', labelEn:'Country / region', type:'select' as const, default:'us', persist:true,
    options: [...APP_STORE_PINNED_COUNTRIES.map(code => storefrontOf(code)!), ...APP_STORE_STOREFRONTS.filter(item => !applePinned.has(item.code))]
      .map(item => ({ value:item.code, label:item.zh, labelEn:item.en.replace(/&#39;/g, "'").replace(/&amp;/g, '&'), ...(applePinned.has(item.code) ? { pinned:true } : {}) })),
  }
  const appleReviewsParser = () => ({ ...parser('data', field('id','id',true), field('author','attributes.userName'), field('title','attributes.title'), field('content','attributes.review',true), field('rating','attributes.rating',false,'number'), field('date','attributes.date')), sample: { data:[{ id:'rev-1', attributes:{ userName:'Alex', title:'Example review', review:'Great experience', rating:4, date:'2026-01-02T03:04:05Z' } }] } })
  const appleVersionsParser = () => ({ ...parser('data[0].attributes.platformAttributes.ios.versionHistory', { ...field('version','versionDisplay',true), fallbackPaths:['externalVersionId'] }, field('date','releaseDate'), field('notes','releaseNotes')), sample: { data:[{ attributes:{ platformAttributes:{ ios:{ versionHistory:[{ versionDisplay:'1.0', releaseDate:'2026-01-02', releaseNotes:'First release' }] } } } }] } })
  const appleCatalogHeaders = { Accept:'application/json', Origin:'https://apps.apple.com', Referer:'https://apps.apple.com/' }
  const appleReviewsRequest: DiscoveryRequest = { method:'GET', path:'/api/apps/v1/catalog/{country}/apps/{id}/reviews', query:{ platform:'web', limit:'20', offset:'{offset}', sort:'{sort}' }, headers:appleCatalogHeaders }
  const appleVersionsRequest: DiscoveryRequest = { method:'GET', path:'/api/apps/v1/catalog/{country}/apps/{id}', query:{ platform:'iphone', extend:'versionHistory' }, headers:appleCatalogHeaders }
  const apple: DiscoveryRule = {
    ...base, recipeVersion:3, id:'apple', name:'App Store', type:'app', domain:'apps.apple.com', apiDomain:'itunes.apple.com', path:'/{country}/app/id{id}',
    linkPatterns:['/{country}/app/{slug}/id{id}','/{country}/app/id{id}','/app/{slug}/id{id}','/app/id{id}'],
    request:get('/lookup',{id:'{id}', country:'{country}'}), searchRequest:get('/search',{term:'{keyword}',country:'{country}',media:'software',entity:'software',limit:'25'}),
    map:{title:'trackName',author:'artistName',metric:'averageUserRating'}, sample:{results:[{trackId:6448311069,trackName:'ChatGPT',artistName:'OpenAI',averageUserRating:4.82}]},
    parser:parser('results', field('title','trackName',true), field('author','artistName'), field('metric','averageUserRating',false,'number'), field('id','trackId',true)),
    params:[appleCountryParam],
    charts:appleCharts,
    categories:chartCategories(appleCharts, appleCategories),
    tabs:[tab('概览','overview'),tab('多国对比','compare'),tab('榜单','ranking'),{ ...tab('评价','reviews',appleReviewsRequest,appleReviewsParser()), apiDomain:'apps.apple.com' },{ ...tab('版本','versions',appleVersionsRequest,appleVersionsParser()), apiDomain:'apps.apple.com' },tab('收入','revenue')],
  }
  const githubCharts = [keyedChart('trending', chart('热门仓库','metric',repoPage(ghSearch,{q:'stars:>10000',sort:'stars',order:'desc'}),{...parser('items',...repositoryFields()),dedupeKey:'id'})),keyedChart('recent', chart('最近更新','recent',repoPage(ghSearch,{q:'stars:>100',sort:'updated',order:'desc'}),{...parser('items',...repositoryFields()),dedupeKey:'id'}))]
  const githubAccountCharts = [
    { ...keyedChart('stars', chart('我的 Star','recent',repoPage('/user/starred',{sort:'updated',direction:'desc'}),{...parser('$',...repositoryFields()),dedupeKey:'id',sample:[repoSample]})), requiresAccount: true },
    { ...keyedChart('repos', chart('我的项目','recent',repoPage('/user/repos',{affiliation:'owner',visibility:'all',sort:'updated',direction:'desc'}),{...parser('$',...repositoryFields()),dedupeKey:'id',sample:[repoSample]})), requiresAccount: true },
  ]
  const githubCategories = ['TypeScript','JavaScript','Swift','Rust','Python','Go'].map(lang=>category(lang,lang,'lang'))
  const github: DiscoveryRule = {
    ...base, recipeVersion:3, id:'github', name:'GitHub', type:'repo', domain:'github.com', apiDomain:'api.github.com', path:'/{owner}/{repo}', linkPatterns:['/{owner}/{repo}'],
    request:get(ghBase), searchRequest:repoPage(ghSearch,{q:'{keyword}'}), map:{title:'full_name', author:'owner.login', metric:'stargazers_count'},sample:repoSample,parser:parser('$',...repositoryFields()),
    auth:{ type:'token', label:'GitHub 账号', labelEn:'GitHub account', loginUrl:'https://github.com/settings/tokens/new', capabilities:['profile','saved','following','owned','write'] },
    charts:[...githubCharts, ...githubAccountCharts],
    categories:chartCategories(githubCharts, githubCategories),
    tabs:[tab('概览','overview'),tab('README','readme',get(ghBase+'/readme'),readmeParser),tab('版本发布','release',repoPage(ghBase+'/releases'),releaseParser),tab('Issues','issues',repoPage(ghBase+'/issues',{state:'all'}),issueParser)],
  }
  const play: DiscoveryRule = {
    ...base,id:'play',name:'Google Play',type:'app',domain:'play.google.com',apiDomain:'play.google.com',path:'/store/apps/details?id={id}',linkPatterns:['/store/apps/details?id={id}'],
    request:get('/store/apps/details',{id:'{id}'}),map:{title:'title',author:'author',metric:'rating'},sample:{id:'com.duolingo',title:'Duolingo',author:'Duolingo, Inc.',rating:4.7},
    charts:[],categories:[],tabs:[tab('概览','overview'),tab('评价','reviews'),tab('版本','versions')],
  }
  const xhsChannelCategories: DiscoveryCategory[] = [
    ['穿搭','homefeed.fashion_v3'], ['美食','homefeed.food_v3'], ['彩妆','homefeed.cosmetics_v3'], ['影视','homefeed.movie_and_tv_v3'],
    ['职场','homefeed.career_v3'], ['情感','homefeed.love_v3'], ['家居','homefeed.household_product_v3'], ['游戏','homefeed.gaming_v3'],
    ['旅行','homefeed.travel_v3'], ['健身','homefeed.fitness_v3'], ['视频','homefeed.video_v3'],
  ].map(([label, value]) => ({ ...category(label, value, 'category', 'channel'), chart: '推荐' }))
  const red: DiscoveryRule = {
    ...base, recipeVersion:4, id:'red', name:'小红书', type:'note', domain:'www.xiaohongshu.com', apiDomain:'edith.xiaohongshu.com', path:'/explore/{id}', linkPatterns:['/explore/{id}','/discovery/item/{id}'],
    request:xhsFeedRequest(), searchRequest:xhsSearchRequest(),
    map:{title:'note_card.title',author:'note_card.user.nickname',metric:'note_card.interact_info.liked_count'},
    sample:xhsNoteParser().sample, parser:xhsNoteParser(),
    params:[
      { name:'noteType', label:'类型', labelEn:'Type', type:'select', default:'0', options:[
        { value:'0', label:'全部', labelEn:'All' }, { value:'1', label:'视频', labelEn:'Video' }, { value:'2', label:'图文', labelEn:'Image & text' },
      ] },
      { name:'sort', label:'排序', labelEn:'Sort', type:'select', default:'general', options:[
      { value:'general', label:'综合', labelEn:'General' }, { value:'time_descending', label:'最新', labelEn:'Latest' },
      { value:'popularity_descending', label:'最多点赞', labelEn:'Most liked' }, { value:'comment_descending', label:'最多评论', labelEn:'Most commented' }, { value:'collect_descending', label:'最多收藏', labelEn:'Most saved' },
    ] }],
    auth:{ type:'cookie', label:'小红书账号', labelEn:'Xiaohongshu account', loginUrl:'https://www.xiaohongshu.com/login', cookieDomains:['edith.xiaohongshu.com'], cookieNames:['a1','web_session'], capabilities:['search','feed','saved','liked','albums'] },
    charts:[
      keyedChart('recommend', chart('推荐','source',xhsHomefeedRequest(),xhsNoteParser())),
      // 手动翻页：limit 只控制可继续加载的最大条数，不会自动发请求（避免触发风控）。
      { ...keyedChart('saved', chart('我的收藏','source',xhsOwnNotesRequest('/api/sns/web/v2/note/collect/page'),xhsAccountNoteParser())), requiresAccount:true, limit:5000 },
      { ...keyedChart('liked', chart('我的点赞','source',xhsOwnNotesRequest('/api/sns/web/v1/note/like/page'),xhsAccountNoteParser())), requiresAccount:true, limit:5000 },
      { ...keyedChart('albums', chart('我的专辑','source',xhsBoardsRequest(),xhsBoardParser())), requiresAccount:true, limit:5000 },
    ], categories:xhsChannelCategories,
    tabs:[tab('内容','article',xhsFeedRequest(),xhsArticleParser()), tab('评论','comments',xhsCommentRequest(),xhsCommentsParser()), tab('作者','author',undefined,xhsAuthorParser())],
  }
  return structuredClone([apple, github, play, red].map(withPage))
}

function withPage(rule: DiscoveryRule): DiscoveryRule {
  return { ...rule, page: defaultDiscoveryPage(rule) }
}

export function newDiscoveryRule(): DiscoveryRule {
  return withPage({ id:'custom',name:'',type:'article',version:'1.0.0',recipeVersion:2,enabled:true,interval:'manual',domain:'example.org',apiDomain:'example.org',path:'/item/{id}',linkPatterns:['/item/{id}'],
    request:get('/item/{id}'),searchRequest:get('/search',{q:'{keyword}'}),sample:{data:{id:'demo',title:'示例内容',author:{name:'示例作者'},value:0}},map:{title:'data.title',author:'data.author.name',metric:'data.value'},
    charts:[],categories:[],tabs:[tab('概览','overview'),tab('来源数据','json')],
  })
}

// Editor helpers
export function defaultDiscoveryParser(section: Scope, rule: DiscoveryRule, index = 0): DiscoveryParser {
  const row = section === 'base' ? rule : rule[section][index]
  if (row?.parser) return structuredClone(row.parser)
  if (section === 'base') return parser('$', ...Object.entries(rule.map).map(([k,p])=>field(k,p,k==='title')))
  if (section === 'charts') {
    return rule.id === 'apple' ? parser('feed.results',field('id','id',true),field('title','name',true),field('author','artistName'),field('category','genres[0].name'),field('releaseDate','releaseDate'),field('url','url'))
      : parser('items',field('id','id',true),field('title','title',true),field('author'),field('metric'))
  }
  if (section === 'categories') return parser('items',field('match',rule.categories[index]?.field||'category'),field('title'),field('category'))
  const t=rule.tabs[index]
  switch(t?.kind){
    case 'text': return parser('$',field('value',t.field||'description',true))
    case 'fields': case 'json':return parser('$',field('value',t.field||'$',true,'json'))
    case 'release':return structuredClone(releaseParser)
    case 'readme':return parser('$',field('description',t.field||'description'))
    case 'issues':return structuredClone(issueParser)
    case 'versions':return parser('versions',field('version','version',true),field('date','releaseDate'),field('notes','releaseNotes'))
    case 'comments':case 'reviews':return parser(t.kind,field('id'),field('author'),field('stars','rating',false,'number'),field('title'),field('content','content',true),field('date'))
    case 'compare':return parser('regions',field('code'),field('rating'),field('count'),field('price'),field('version'))
    case 'ranking':return parser('rankings',field('title'),field('rank'))
    case 'gallery':return parser('screens',field('image','$',true))
    case 'video':return parser('$',field('video',t.field||'video',true))
    case 'author':return parser('$',field('author'),field('description'))
    case 'trend':case 'revenue':return parser('$',field('value',t.field||'metric'))
    default:return parser('$',field('title'),field('author'),field('description'),field('version'),field('category'))
  }
}

function sampleKey(rule:DiscoveryRule):string {
  const paths = rule.id==='github'?['full_name']:rule.id==='apple'?['results[0].trackId']:rule.id==='red'?['data.items[0].id']:['data.id','id','item.id']
  for(const path of paths){const id=readMapped(rule.sample,path);if(typeof id==='string'||typeof id==='number')return String(id)}
  return ''
}
export function discoveryTestVars(rule:DiscoveryRule,item?:DiscoveryItem):Record<string,unknown>{
  const id=item?.id||sampleKey(rule)||'demo'
  const name=String(item?.raw?.full_name||id)
  const [owner,repo]=name.split('/')
  const defaults=paramVariables(discoveryParamDefaults(rule))
  const sampleRecord=rule.id==='red'?readMapped(rule.sample,'data.items[0]'):rule.sample
  const detail=item?.raw||(rule.id==='red'&&sampleRecord&&typeof sampleRecord==='object'?{...(sampleRecord as Record<string,unknown>),xsec_token:'sample-token',xsec_source:'pc_search'}:sampleRecord)
  return {id,owner,repo:repo||'demo',country:'us',category:'',keyword:'design',sort:'recent',limit:12,page:1,offset:0,cursor:'',account:'demo-brand',detail,slug:'app',...defaults,...(item?.country?{country:item.country}:{})}
}
export function exampleDiscoveryUrl(rule:DiscoveryRule):string {
  const vars=discoveryTestVars(rule)
  const template=rule.linkPatterns[0]||rule.path||'/{id}'
  const path=template.replace(/[{]([a-zA-Z0-9_]+)[}]/g,(_,k:string)=>encodeURIComponent(String(vars[k]??'demo')))
  return path.startsWith('/')?'https://'+rule.domain+path:path
}
export function visibleDiscoveryTab(t:DiscoveryTab,item:DiscoveryItem):boolean {
  if(!t.enabled)return false
  if(!t.when)return true
  try {
    const extra = Object.fromEntries((item.extra ?? []).map(field => [field.key, field.value]))
    const value=readMapped({...item.raw,...item,...extra},t.when)
    return Array.isArray(value)?value.length>0:value!==undefined&&value!==null&&value!==''&&value!==false
  } catch { return false }
}
export function discoverySample(rule:DiscoveryRule,section:Scope,index=0,item?:DiscoveryItem):unknown {
  if(section==='base')return rule.sample
  const block=rule[section][index]
  if(block?.parser?.sample!==undefined)return block.parser.sample
  const example={id:'sample-1',title:'示例内容',description:'仅用于验证字段',author:'示例作者',category:'Productivity',metric:0,version:'1.0',lang:'TypeScript'}
  const data=item?{...example,...item.raw,...item}:example
  if(section==='categories')return {items:[data]}
  if(section==='charts'){
    if(rule.id==='github')return {items:[repoSample]}
    if(rule.id==='red')return rule.sample
    if(rule.id==='apple')return {feed:{results:[{id:'6448311069',name:'ChatGPT',artistName:'OpenAI',genres:[{name:'Productivity'}],releaseDate:'2026-01-02',url:'https://apps.apple.com/us/app/chatgpt/id6448311069'}]}}
    return {items:[data]}
  }
  const review={id:'r1',rating:4,author:'Alex',title:'Example',content:'Great experience',date:'2026-01-02'}
  switch(rule.tabs[index]?.kind){
    case 'issues':return [{id:101,number:1,title:'Example issue',comments:0,labels:[{name:'bug'}],created_at:'2026-01-04'},{id:102,number:2,title:'Example PR',pull_request:{},comments:1}]
    case 'release':return [{tag_name:'v1.0',body:'First release',published_at:'2026-01-02'}]
    case 'readme':return {content:'IyBIZWxsbyBXb3JsZAo=',encoding:'base64',description:'Example'}
    case 'reviews':return {reviews:[review]}
    case 'comments':return {comments:[review]}
    case 'versions':return {versions:[{version:'1.0.0',releaseDate:'2026-01-02',releaseNotes:'First release'}]}
    case 'gallery':return {screens:['https://example.org/cover.jpg']}
    case 'video':return {video:'https://example.org/example.mp4'}
    case 'compare':return {regions:[{code:'us',rating:4.8,count:32,price:'Free',version:'1.0'}]}
    case 'ranking':return {rankings:[{title:'Top Free',rank:1}]}
    default:return data
  }
}

export function testDiscoveryRule(input:DiscoveryRule,url:string){
  const rule=normalizeRule(input)
  const vars=matchLink(rule,url.trim())
  if(!vars)throw new Error('链接域名或路径与站点规则不符')
  const parsed=parseResponse(defaultDiscoveryParser('base',rule),rule.sample)
  if(parsed.output.length!==1)throw new Error('基础信息应匹配一条记录')
  const fields=parsed.output[0]
  if(!String(fields.title??'').trim())throw new Error('标题未匹配')
  const key=sampleKey(rule)||String(fields.id??'')
  if(key&&(rule.id==='github'?key.toLowerCase()!==vars.id.toLowerCase():key!==vars.id))throw new Error('链接对象与示例响应不一致')
  const context={...discoveryTestVars(rule),...vars,...paramVariables(resolveDiscoveryParams(rule,undefined,undefined,vars))}
  const plan=buildRequestPlan(rule.apiDomain,rule.request,context)
  for(const section of ['charts','categories','tabs'] as const){
    rule[section].forEach((block,index)=>{
      if(!block.enabled||!block.parser)return
      try {parseResponse(block.parser,discoverySample(rule,section,index))}
      catch(err){throw new Error(`${block.label}: ${err instanceof Error?err.message:'解析失败'}`)}
    })
  }
  return {rule,fields,vars,url:plan.url}
}
