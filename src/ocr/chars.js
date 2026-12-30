// Character classes and the few simplified shapes the recogniser returns for traditional print.

export const isHan = c => /\p{Script=Han}/u.test(c ?? '');
export const isLetter = c => /[\p{L}\p{N}]/u.test(c ?? '');

/** Compatibility ideographs, radicals and vertical forms (common in PDF text layers) → the usual character. */
export const usual = c => /[\u2e80-\u2fdf\uf900-\ufaff\ufe10-\ufe4f]/.test(c) ? c.normalize('NFKC') : c;

// simplified, traditional. Only pairs where the simplified shape is not itself normal traditional text.
const PAIRS = '爱愛满滿谢謝赞讚颂頌圣聖灵靈门門开開过過这這们們为為说說话話让讓时時国國实實恒恆远遠现現宝寶坚堅荣榮应應许許会會来來对對个個与與万萬乐樂祷禱赐賜领領导導风風飞飛给給经經诗詩词詞献獻亲親从從离離义義圆圓声聲听聽唤喚欢歡庆慶敌敵胜勝战戰无無处處尽盡归歸复復传傳扬揚举舉称稱认認识識记記讲講读讀谁誰请請诉訴语語愿願顾顧虑慮忧憂伤傷难難当當发發变變边邊还還进進运運连連迹跡适適选選遗遺邻鄰医醫释釋钉釘针針铺鋪锁鎖链鏈长長间間闻聞阳陽阴陰队隊阶階际際陈陳险險隐隱双雙叹嘆叫叫吗嗎听聽启啟呜嗚团團园園围圍图圖场場坏壞块塊尘塵墙牆备備够夠头頭夺奪奋奮妈媽孙孫学學宁寧宫宮审審宽寬寻尋将將层層属屬岁歲岂豈币幣师師帐帳带帶帮幫广廣庙廟库庫废廢张張弥彌弯彎强強归歸录錄彻徹径徑忆憶怀懷态態总總恳懇恶惡悦悅惊驚惧懼惯慣愤憤执執扑撲扫掃抚撫护護报報担擔拥擁择擇挥揮损損换換据據摆擺敛斂数數断斷旧舊昼晝显顯晓曉暂暫术術机機杀殺权權条條杨楊极極构構枪槍标標树樹样樣桥橋梦夢检檢欧歐残殘毁毀气氣汉漢汤湯沟溝没沒沧滄泪淚洁潔浅淺浇澆浊濁测測济濟浑渾浓濃涌湧润潤涨漲渐漸湾灣湿濕滚滾滞滯灭滅灯燈灾災烂爛炼煉热熱烦煩烧燒营營牵牽犹猶狮獅独獨猎獵环環玛瑪画畫异異疗療疯瘋监監盖蓋盘盤眼眼睁睜瞒瞞矿礦码碼础礎确確礼禮祸禍禅禪种種积積称稱稳穩穷窮窃竊竞競笔筆筑築简簡类類粮糧紧緊纪紀约約红紅纯純纵縱纷紛纸紙纹紋纺紡线線练練组組细細织織终終绍紹绕繞绘繪结結络絡绝絕统統继繼绩績绪緒续續绵綿维維绿綠缘緣缝縫缠纏缩縮网網罗羅罚罰罢罷职職联聯聪聰肃肅肠腸肤膚胆膽脏臟脱脫脸臉腾騰舍捨舰艦艰艱节節苍蒼苏蘇荐薦药藥莱萊莲蓮获獲蓝藍虚虛虽雖蚁蟻补補装裝袭襲观觀规規视視览覽觉覺觅覓计計订訂讨討训訓议議讯訊记記访訪设設证證评評诅詛试試该該详詳诚誠误誤诲誨诵誦调調谅諒谈談谊誼谋謀谎謊谐諧谓謂谕諭谦謙谨謹谱譜贝貝负負贡貢财財责責贤賢败敗账賬货貨质質贩販贪貪贫貧购購贯貫贱賤贴貼贵貴贷貸贸貿费費贺賀贼賊贾賈资資赋賦赌賭赎贖赏賞赖賴赚賺赛賽赢贏赵趙趋趨跃躍践踐踪蹤车車轨軌轩軒转轉轮輪软軟轰轟轻輕载載较較辅輔辆輛辈輩辉輝输輸辖轄辞辭达達迁遷迈邁迟遲递遞逻邏遥遙郑鄭酿釀钟鐘钢鋼钱錢铁鐵铃鈴铜銅银銀锅鍋错錯锤錘锦錦键鍵锯鋸锻鍛镇鎮镜鏡闪閃闭閉问問闯闖闲閒闷悶闹鬧阅閱阔闊队隊阵陣陆陸随隨隶隸雾霧静靜韩韓页頁顶頂顷頃项項顺順须須顽頑顿頓预預颅顱颇頗颈頸频頻颗顆题題颜顏额額颠顛飘飄饥飢饭飯饮飲饰飾饱飽饲飼饶饒饼餅饿餓馆館馈饋马馬驭馭驯馴驰馳驱驅驳駁驴驢驶駛驻駐驾駕骂罵骄驕验驗骑騎骗騙骚騷鱼魚鲁魯鲜鮮鸟鳥鸡雞鸣鳴鸭鴨鹅鵝鹰鷹鹿鹿麦麥黄黃齐齊齿齒龙龍龟龜祢祢耶耶稣穌惊驚恋戀';
const SIMPLE = new Map(), TRADITIONAL = new Set();
// shapes of other scripts the model falls into
SIMPLE.set('讃', '讚');
for (let i = 0; i < PAIRS.length; i += 2) {
  if (PAIRS[i] === PAIRS[i + 1]) continue;
  SIMPLE.set(PAIRS[i], PAIRS[i + 1]);
  TRADITIONAL.add(PAIRS[i + 1]);
}

/** Is this body of text printed in traditional characters? (祢 and 祂 alone say nothing.) */
export function isTraditional(text) {
  let t = 0, s = 0;
  for (const c of text) { if (TRADITIONAL.has(c)) t++; else if (SIMPLE.has(c)) s++; }
  return t > 2 * s;
}

export const toTraditional = text => [...text].map(c => SIMPLE.get(c) ?? c).join('');
