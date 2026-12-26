# 维护开发库文档

读者从[开发库](../../sdk/README.md)选择任务。新增能力时，把它接到读者最可能先找到的对象上。例如检查显示器刷新，读者通常先找到读导线的 `Simulation.read`。在这个方法旁说明怎样确认设备接收，在两种语言的任务页中给出能让两种读数分开的例子。

参考页随代码提交。改动签名、解释或示例后，在仓库根目录运行以下命令。执行示例需先按 [Python 指南](../../sdk/python/projects.md#从源码安装)准备本地后端和运行环境。

```sh
npm run docs:sdk
npm run check:docs
node --test scripts/workbench/bundle-python.test.mts scripts/workbench/bundle-typescript.test.mts
```

- 在 [Python](../../sdk/python/sequence.md) 和 [Node](../../sdk/typescript/simulation.md) 的短页中保留完整的打开、测量、读取与释放过程。短页的程序须与各自 `examples` 下的文件相同。需要展示另一种调用顺序时，写出能运行的例子，避免在正文另写一份未经验证的调用。把更多变体放在同目录的 `timing.md`，工程操作放在 `projects.md`。
- Python 参考取自 `vibelogisim.__all__`、签名、字段和文档字符串。新增仅通过方法返回的对象时，更新 [RETURNED](python-reference.py)。命令行 `vibelogisim guide Simulation.read` 直接读取同一份参考。
- TypeScript 参考从构建后的声明读取。将 JSDoc 写在公开成员、可见的重载和模块扩展上。[生成器](typescript-reference.mjs) 使用仓库锁定的 TypeScript 编译器接口。升级时检查 Node 和 Host 两页的差异，尤其注意重命名导出、继承与同名辅助类型。
- [检查](check-guides.py) 重建声明，比较三份参考页，验证相对链接及页内标题。它核对两端短页中的代码、启动命令和输出，运行同一个寄存器，区分先走时钟、先设输入和同拍复位。它还执行两份入门示例，改错预期后再运行一次，核对草稿没有写入文件。时序示例在工程关闭后修订预期，跨语言交换前后两份用例，分别检查整表与更正项。同拍复位示例双向交换三份读数，检查原端口并逐点复验。检查还执行两份指南中修改刷新规则的代码，检查原件并重开副本重新测量。其他片段的前置条件见各自所在章节。
- 新增随包文件时，同步 Python 的 `pyproject.toml` 和 `_guide.py`、Node 的 `package.json` 以及对应的 `scripts/workbench/bundle-*.mts` 清单。用打包测试检查解压后引用的文件仍可找到。

两种语言共用相同的电路事实和判据。语言各自的例子可以采用上下文管理器或异步调用等惯用写法。交换测试还要检查一种语言保存的电路在另一种语言里读到了什么。
