# 建筑和道路的实景对照

立面和路面全部由程序生成，没有使用照片贴图。样式按 Wikimedia Commons 上标注了街道和拍摄日期的照片归纳，照片只用来观察，没有放进仓库。

| 改前 | 改后 |
| --- | --- |
| ![后海滨路改前](realism/resid-before.jpg) | ![后海滨路改后](realism/resid-after.jpg) |
| ![海德三道改前](realism/houhai-before.jpg) | ![海德三道改后](realism/houhai-after.jpg) |

城中村街道：

![城中村街道](realism/village.jpg)

## 看到的特征和对应的做法

| 实景 | 做法 | 参考照片 |
| --- | --- | --- |
| 住宅外墙是米黄、米白瓷砖，阳台大半封成窗，有飘窗和空调百叶，屋顶有装饰构架 | [立面着色器](../src/world/materials.ts)逐户决定封窗、窗帘和晾衣，[屋顶构架](../src/world/tilegen.ts)用真实几何 | [南海大道 07](https://commons.wikimedia.org/wiki/File:SZ_深圳_Shenzhen_福田_Futian_南海大道_Nanhai_Blvd_October_2019_SS2_07.jpg)、[16](https://commons.wikimedia.org/wiki/File:SZ_深圳_Shenzhen_福田_Futian_南海大道_Nanhai_Blvd_October_2019_SS2_16.jpg)、[19](https://commons.wikimedia.org/wiki/File:SZ_深圳_Shenzhen_福田_Futian_南海大道_Nanhai_Blvd_October_2019_SS2_19.jpg) |
| 城中村贴白色条砖，绿玻璃窗外有防盗网、雨篷和外机，底层门头连成一排 | 条砖勾缝、绿玻璃、窗下锈迹，加上雨篷、挑檐和更密的店招 | [白石洲街道](https://commons.wikimedia.org/wiki/File:Streets_in_Baishizhou,_Shenzhen.jpg)、[石厦村](https://commons.wikimedia.org/wiki/File:SZ_深圳_Shenzhen_福田_Futian_石廈村_ShiXiaCun_城中村_village_shops_August_2024_R12S.jpg)、[上沙村](https://commons.wikimedia.org/wiki/File:深圳城中村-上沙村_shang_sha_cun_-_panoramio.jpg) |
| 写字楼用浅色石材竖柱夹蓝色玻璃带，或整层横向带窗 | 办公楼分竖柱、横带和方窗三种 | [东滨路与科苑南路口](https://commons.wikimedia.org/wiki/File:SZ_深圳灣_Shenzhen_Bay_Nanshan_Keyuan_South_Road_Dongbin_Road_July_2023_Px3_01.jpg)、[南头街](https://commons.wikimedia.org/wiki/File:SZ_深圳_Shenzhen_南山_Nanshan_南投街_Nantou_Street_blue_sign_rain_June_2025_R12S_02.jpg) |
| 旧沥青发灰，有轮迹、补丁、灌缝和井盖，路口前有导向箭头，路缘旁画黄线 | [路面旧化层](../src/world/roadWear.ts)沿道路坐标绘制，箭头和黄线并入标线网格 | [东滨路](https://commons.wikimedia.org/wiki/File:SZ_深圳_Shenzhen_南山區_Nanshan_東濱路_Dongbin_Road_Keyuan_South_Road_July_2023_Px3.jpg)、[南海大道 05](https://commons.wikimedia.org/wiki/File:SZ_深圳_Shenzhen_福田_Futian_南海大道_Nanhai_Blvd_October_2019_SS2_05.jpg) |
| 人行道是灰褐色小砖，夹着浅色砖 | 重调铺装配色，路缘石按一米分块，并按常见做法补上黄色盲道 | [东滨路人行道](https://commons.wikimedia.org/wiki/File:SZ_深圳_Shenzhen_南山區_Nanshan_東濱路_Dongbin_Road_深圳湾一号_One_Shenzhen_Bay_view_Keyuan_South_Road_July_2023_Px3_01.jpg) |

石厦村和上沙村在福田，建筑形制与南山的城中村相同，用来补足近景细节。

## 开销

RTX 3060，1920 × 1080，精细档，解除帧率限制，各测一轮 90 帧：

| 场景 | GPU 中位数，改前 → 改后 | 绘制次数 | 三角形 |
| --- | --- | --- | --- |
| 南头街景 | 4.05 → 4.14 毫秒 | 265 → 278 | 120 万 → 125 万 |
| 科苑路雨夜 | 5.02 → 5.20 毫秒 | 318 → 329 | 128 万 → 129 万 |
| 深圳湾 | 4.89 → 4.96 毫秒 | 350 → 372 | 135 万 → 139 万 |

旧化层只输出一个与画面相乘的系数，光照、阴影和湿路倒影沿用原有路面，170 米外不再绘制。
