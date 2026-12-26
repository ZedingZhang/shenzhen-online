# 地图数据许可 / Map data license

本目录的数据不适用仓库根目录的 PolyForm Noncommercial 许可证。

- `city.json`、`tiles.bin`、`cover.png`：由 OpenStreetMap 数据编译而来，© OpenStreetMap contributors，依据 [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 提供。
- `terrain.bin`：由 Terrain Tiles 地形数据编译而来，沿用[原数据来源的条款与署名](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)。

发布时生成的 `areas-*/start.bin` 和 `areas-*/*-*.bin` 是 `tiles.bin` 的分区文件，`areas-*/height.bin` 是 `terrain.bin` 的无损差分编码。它们分别沿用对应源文件的许可与署名。

The data in this directory is not covered by the PolyForm Noncommercial License in the repository root. See the terms above.
