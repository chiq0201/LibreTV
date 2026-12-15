LibreTV 本地补丁说明（脚本目录版）
==================================

一、这个补丁包含两部分
A. 分集名 + 垂直排列
   采集站 vod_play_url 是「分集名$地址#分集名$地址」，官方只取地址、丢掉名字。
   补丁让详情接口多返回 episodeTitles（与 episodes 一一对应），
   并把详情弹窗、播放页的剧集列表从方格数字改成竖排、显示完整分集名。
   源没给名字时回退「第 N 集」。episodes 结构不变，播放/测速/观看记录不受影响。

B. 跨设备同步（新增功能）
   设置、观看记录、播放进度、搜索记录写入一个 JSON 文件（路径可在设置里改），
   多台设备指向同一个被百度云同步的文件即可配置与进度一致。
   设置 → 数据 → 跨设备同步：开关、文件路径、保留条数（默认 100）、立即上传/拉取。

   原理、改动位置、数据文件结构、macOS 部署与升级办法，见安装目录的「补丁说明.txt」。

二、目录内容
apply-patch.mjs   改代码 + 写入新增文件的脚本（幂等，可重复执行）
build-deploy.ps1  编译 + 部署（自动停服务、备份旧版、启动新版、探活）
files/            补丁自带的新增模块，会被原样写入源码树：
                  src/app/api/store/route.ts
                  src/lib/cloud-sync.ts
                  src/components/cloud-sync-panel.tsx
README.txt        本说明

三、官方发新版后，怎么继续用补丁
前提：下载「源码」，不是 standalone 包。

  1. 下载源码包
     https://codeload.github.com/LibreSpark/LibreTV/tar.gz/refs/tags/v2.25.0
     （把 v2.25.0 换成实际版本号），解压到某个目录，例如 D:\app\.build\src

  2. 打补丁
     D:\app\LibreTV\runtime\node\node.exe ^
       D:\app\LibreTV\patch\apply-patch.mjs ^
       D:\app\.build\src
     正常输出：应用 28 项、已存在 0 项、失败 0 项
     （25 处文本替换 + 3 个新增文件从 patch/files 写入；重复执行会显示「已打过 / 已存在」）

  3. 编译并部署
     pwsh -File D:\app\LibreTV\patch\build-deploy.ps1 -SrcDir D:\app\.build\src
     依赖没变化时加 -SkipInstall，快一些。

  4. 验证
     http://127.0.0.1:18888/ 搜一部综艺：分集竖排且有名字；
     设置 → 数据 → 跨设备同步：存在且能上传（数据文件 mtime 会变）。

四、如果 apply-patch 提示「不匹配」
说明官方改动了对应文件的那几行。处理：
  1. 打开 apply-patch.mjs，找到报错那条的 from / to；
  2. 对照新版源码把 from 改成新版原文、to 改成同样效果的改法；
  3. 重新执行第 2 步。
文本替换涉及的文件固定是这 7 个：
  src/lib/types.ts
  src/lib/cms-parser.ts
  src/components/detail-modal.tsx
  src/app/watch/page.tsx
  src/lib/db.ts
  src/lib/store.ts
  src/components/providers.tsx
  src/components/source-manager.tsx
新增文件（3 个）不依赖锚点，永远整文件覆盖：改它们直接改 files/ 下的副本即可。

五、注意事项
- 必须用 D:\app\LibreTV\runtime\node 里的 Node 22，系统里的 Node 14 编译不了 Next 15。
- 构建必须带 DOCKER_BUILD=1 才会输出 standalone（build-deploy.ps1 已设置）。
- 部署只替换 server.js / .next / node_modules / public / package.json；
  start.ps1、快捷方式、app.ico、data 目录（同步配置与数据文件）、使用说明都保留。
- 旧版本自动备份到 D:\app\LibreTV\.backup\<时间戳>\，确认新版正常后可手动删除。
- 直接拿官方 standalone 包覆盖会丢补丁，需要重新走「三」的 2、3 步。

六、撤销补丁
- 仅关同步：设置里关闭开关即可，代码与数据文件都留着。
- 完全撤销：用官方源码/standalone 覆盖 server.js / .next / node_modules / public，
  再删除 patch 目录与 data\sync-config.json。