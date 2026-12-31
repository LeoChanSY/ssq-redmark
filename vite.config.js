import { defineConfig } from "vite";

// 打包后部署在子路径 /ssq-redmark/ 下，静态资源与数据文件均带该前缀
export default defineConfig({
  base: "/ssq-redmark/",
});
