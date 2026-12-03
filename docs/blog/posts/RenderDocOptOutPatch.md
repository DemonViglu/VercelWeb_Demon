---
date: 2026-10-13
categories:
    - Tech
---


# 一个字节：让 RenderDoc 能截帧一个「拒绝被 Hook」的 D3D11 游戏


<!-- more -->


## 缘起

想搞清楚某款 Unity/D3D11 网游里**冰面**是怎么渲染的（菲涅尔、折射抓屏、次表面散射近似还是平面反射）。

静态路线先被堵死：

- 安装目录里**没有 `GameAssembly.dll`、也没有 `UserAssembly.dll`**，只有 80 MB 的 `global-metadata.dat` —— 代码程序集缺失，读不到调用着色器的那一侧
- 资源全在 `StreamingAssets\AssetBundles\blocks\*.blk`（加密块）里，着色器源码/字节码都不以明文存在

那就只剩动态截帧一条路。工具选了 **RenderDoc 1.47（Development 构建，自带源码和 Python 模块）**。

结果是一场挺典型的排障：**两次不同的失败，最后收敛到一个字节上。**


## 第一次失败：晚注入

游戏先正常跑起来，再用 `renderdoccmd inject` 注入。

日志显示注入本身是**成功**的（`Listening for target control on 38920`），但通过 target control 查询：

```
connected=True   target='GenshinImpact'   pid=...   active API=''
```

`active API` 是空的 —— RenderDoc 一个图形 API 都没挂上，因此 F12 毫无反应（抓帧热键只在被 Hook 的 Present 路径里被轮询）。

!!! note "顺便一提：那个非零退出码是正常的"
    `renderdoccmd inject` 成功时返回的不是 0，而是 **injection ident**。读一下源码就清楚：

    ```cpp
    ExecuteResult result = RENDERDOC_InjectIntoProcess(pid, env, conv(capfile), cmdopts, false);
    if(result.result.OK())
      return result.ident;      // 成功 → 返回 ident
    return (int)result.result.code;
    ```

    我一开始把它当成失败码，误判了一轮。**工具的输出语义要去源码里确认，别靠猜。**

**为什么晚注入必然失败**：图形调试器是在**创建函数**上做文章的。D3D11 路径下 RenderDoc 挂的是 `D3D11CreateDevice` / `D3D11CreateDeviceAndSwapChain` / DXGI 的 `CreateSwapChain*`，在设备创建的那一刻套上自己的 wrapper 对象。设备早就建好了，创建函数不会再被调用一次 —— 注入再成功也没有机会。


## 第二次失败：从启动就介入，游戏崩了

既然必须在创建前介入，那就让 RenderDoc **从进程启动就参与**：

```powershell
renderdoccmd capture -c E:\...\captures\ice --working-dir <游戏目录> <GenshinImpact.exe>
```

这次 Hook 注册了（D3D11/D3D12/DXGI/Vulkan/GL 全套），但游戏**约 4 秒后就退出了**。

游戏目录里多了一个 `upload_err.log`：

```
upload_crash release upload:369155
200
file upload finish
```

**它崩了，而且崩溃上传器成功把报告送出去了。**（对照实验：不用 RenderDoc 直接启动，游戏稳定存活 —— 所以问题确实出在 RenderDoc 这一侧。）


## 定位：读工具自己的日志

注入进目标进程的 RenderDoc 会把日志写到**目标进程的 TEMP**。关键两行：

```
d3d11_hooks.cpp( 113) - Debug - Call to Create_Internal Flags 81
d3d11_hooks.cpp( 163) - Log   - Application requested not to be hooked.
```

`Flags 81` 是十六进制。查 D3D11 的创建标志：

| 标志 | 值 |
| --- | --- |
| `D3D11_CREATE_DEVICE_SINGLETHREADED` | `0x01` |
| `D3D11_CREATE_DEVICE_PREVENT_ALTERING_LAYER_SETTINGS_FROM_REGISTRY` | `0x80` |

`0x81 = 0x80 \| 0x01`。也就是说，游戏在创建设备时**明确传了「不要改动我的调试层设置」这个标志** —— 这是它主动拒绝图形调试器的方式（反篡改的一部分）。

而 RenderDoc 选择了**配合**：它把这句话理解成「别 Hook 我」，然后主动退让。


## 读源码：一个分支同时造成了两件事

`renderdoc/driver/d3d11/d3d11_hooks.cpp` 的 `Create_Internal`，把关键部分摘出来：

```cpp hl_lines="1 12 17"
HRESULT ret = real(pAdapter, DriverType, Software, Flags, pFeatureLevels, FeatureLevels,
                   SDKVersion, pUsedSwapDesc, ppSwapChain, ppDevice, pFeatureLevel, NULL);
                   //                                                        ^^^^ ppImmediateContext 传的是 NULL

bool suppress = false;

suppress = (Flags & D3D11_CREATE_DEVICE_PREVENT_ALTERING_LAYER_SETTINGS_FROM_REGISTRY) != 0;

if(suppress)
{
  RDCLOG("Application requested not to be hooked.");   // ← 什么都不做
}
else if(SUCCEEDED(ret) && ppDevice)
{
  WrappedID3D11Device *wrap = new WrappedID3D11Device(*ppDevice, params);
  *ppDevice = wrap;
  wrap->GetImmediateContext(ppImmediateContext);        // ← 只有这条路径才回填
  ...
}
```

这里有两层问题，而且是**同一个布尔值**引起的：

1. **`suppress` 为真时不包装设备** → RenderDoc 没拿到对象 → 无法截帧（必然）
2. **`suppress` 为真时 `ppImmediateContext` 永远不会被写入** → 而 `real(...)` 收到的又是 `NULL`，所以**这个指针从头到尾没人填**。如果调用方传了一个有效指针，它读到的就是未初始化的内存

第 2 点意味着：**这一个条件既让截帧不可能，又顺手把游戏搞崩了。** 换句话说，那个 `0x80` 标志本该只是「别改我的调试层设置」，RenderDoc 却把它当成了「别管我」，然后走进了一条会留下悬空指针的分支。

!!! warning "区分观测与推断"
    我**观测到**的是：标志为 `0x81`、RenderDoc 打印了退让日志、游戏在设备创建后约 4 秒退出、崩溃上传器成功上报。
    我**推断**的是：崩溃来自那个未被回填的立即上下文指针。
    推断的依据是：这条分支是该路径上唯一异常的行为，而且——打上补丁后崩溃消失。
    但我**没有**崩溃转储和符号，所以不能声称精确定位到了出错指令。这类区分在逆向里要一直保持。


---

# 动手部分：怎么自己找到并改掉那个字节

下面每一步都给出**实际数值**，你可以拿自己的运行结果对照。所有代码只用 Python 标准库，不需要 pwntools / pefile / LIEF 这类依赖。

!!! info "先明确一件事：偏移量不能照抄"
    本文的绝对偏移（`0x00d899f4` 这类）**只对**下面的这一个构建成立。换一个 RenderDoc 版本、换一个编译器配置，偏移就变了 —— 但**方法不变**：找到字符串 → 找到引用它的 `lea` → 往回找到那个位测试 → 改立即数。所以要照着做的是**流程**，偏移应当由脚本重新推导出来。

### 本文所用的构建指纹

| 项 | 值 |
| --- | --- |
| 版本 | RenderDoc **1.47**，Development 构建（`NO_GIT_COMMIT_HASH_DEFINED_AT_BUILD_TIME`） |
| 文件大小 | **77,473,792** 字节 |
| 原始 SHA-256 | `00186c7e9bce9f887c7a1ed5f9e2865aa45db4de696a8ce7874db53c83974fe9` |
| 打补丁后 SHA-256 | `9945e05cc587e17c8e34ef7cb5f328a87699d10c3482f861c86915af1ba0358a` |

**先核对大小和哈希**。不一致说明你不是这个构建，那就**不要**照抄偏移，直接跑脚本让它自己找。


## 第 0 步：先确认症状对得上

只有出现下面这行日志，才说明你遇到的是同一个问题：

```
d3d11_hooks.cpp( 163) - Log - Application requested not to be hooked.
```

这行日志来自**目标进程**的 TEMP 目录：`%TEMP%\RenderDoc\RenderDoc_<日期>_<时间>.log`（注意是目标进程自己的 TEMP，不是你在哪启动的）。

如果日志里根本没有这行，而是别的现象（比如压根没有 D3D11 相关行），那本文不适用 —— 先去查 `vk_layer.cpp` / `gl_hooks.cpp` 之类有没有别的线索。


## 第 1 步：搞清 PE 里「文件偏移 ↔ RVA」的换算

**这是新手最容易卡住的地方，也是必须理解的一步。**

你在文件里搜到的是**文件偏移**（file offset）；而代码里引用的地址是**RVA**（相对虚拟地址，相对于映像基址）。两者之间隔着**节表**（section table），必须查表换算：

```
文件偏移 = 节.raw + (RVA - 节.rva)
RVA      = 节.rva + (文件偏移 - 节.raw)
```

**不同节的差值不一样** —— 这正是陷阱所在。看这个 DLL 的节表：

```
.text    rva=0x00001000 vsize=0x0385edd7 raw=0x00000400 size=0x0385ee00
.rdata   rva=0x03860000 vsize=0x00d4ba59 raw=0x0385f200 size=0x00d4bc00
```

- `.text` 的差值：`rva - raw = 0x1000 - 0x400 = 0xC00`
- `.rdata` 的差值：`rva - raw = 0x3860000 - 0x385f200 = 0xE00`

后面的实测正好两者都用上了：**日志字符串在 `.rdata`**（用 `0xE00`），**引用它的代码在 `.text`**（用 `0xC00`）。如果你只会用一个固定的差值，这一步就会算错。

节表的位置要顺着 PE 头一层层找：

```
DOS 头 (MZ)
  0x3C: e_lfanew            → PE 头的文件偏移
PE 头
  +0x00: "PE\0\0"
  +0x04: FileHeader (20 字节)
        +0x02: NumberOfSections      (2 字节)
        +0x10: SizeOfOptionalHeader  (2 字节)
  +0x18: OptionalHeader
        +0x00: Magic                 (0x10B = PE32, 0x20B = PE32+)
  +0x18+SizeOfOptionalHeader: 节表，每项 40 字节
        节项 +0x00: Name[8]
        节项 +0x08: VirtualSize       (4)
        节项 +0x0C: VirtualAddress    (4)  ← 节 RVA
        节项 +0x10: SizeOfRawData     (4)
        节项 +0x14: PointerToRawData  (4)  ← 节的文件偏移
```

对应代码：

```python
def parse_pe(data):
    e_lfanew = struct.unpack_from("<I", data, 0x3C)[0]
    assert data[e_lfanew:e_lfanew+4] == b"PE\0\0"
    file_header = e_lfanew + 4
    num_sections = struct.unpack_from("<H", data, file_header + 2)[0]
    size_optional = struct.unpack_from("<H", data, file_header + 16)[0]
    optional = file_header + 20
    magic = struct.unpack_from("<H", data, optional)[0]          # 0x20B = PE32+
    section_table = optional + size_optional
    sections = []
    for i in range(num_sections):
        off = section_table + i * 40
        name = data[off:off+8].rstrip(b"\0").decode("ascii", "replace")
        vsize, rva, rawsize, raw = struct.unpack_from("<IIII", data, off + 8)
        sections.append((name, rva, vsize, raw, rawsize))
    return magic, sections
```

实测输出（`--check` 的前几行）：

```
size    : 77473792 bytes
sha256  : 00186c7e9bce9f887c7a1ed5f9e2865aa45db4de696a8ce7874db53c83974fe9
format  : PE32+
  .text    rva=0x00001000 vsize=0x0385edd7 raw=0x00000400 size=0x0385ee00
  .rdata   rva=0x03860000 vsize=0x00d4ba59 raw=0x0385f200 size=0x00d4bc00
```


## 第 2 步：在文件里找到那条日志字符串

思路很直接：**RDCLOG 的字符串一定以明文躺在 `.rdata` 里**，而且它离代码不远（编译器把 `lea` 指向它）。字符串本身是很强的锚点 —— 比去猜机器码特征靠谱得多。

```python
needle = b"Application requested not to be hooked."
offsets = []
start = 0
while True:
    hit = data.find(needle, start)
    if hit < 0: break
    offsets.append(hit)
    start = hit + 1
```

实测结果：**全文件只有 1 处命中**，这对定位非常有利。

```
step 1 - locate the log string
  'Application requested not to be hooked.'
    file offset 0x03a04250  ->  rva 0x03a05050
```

换算校验：`0x03a04250 + 0xE00 = 0x03a05050` ✓（`.rdata` 的差值）

!!! warning "卡点"
    - **命中 0 处**：不是这个构建，或者这个版本没有这条日志。别继续了，先确认版本。
    - **命中多处的**：字符串可能被别的数据碰巧包含。逐个当作候选，后面的流程对每个都跑一遍，取能通过第 4 步校验的那个。


## 第 3 步：找到引用它的代码（RIP 相对 `lea`）

x64 下代码引用数据用的是 **RIP 相对寻址**：指令里存的不是绝对地址，而是**相对于「下一条指令地址」的 32 位有符号偏移**。

```
48 8D /r        LEA r64, m        ; REX.W + opcode 8D
modrm 的 mod=00, rm=101  →  操作数是 [RIP + disp32]
```

关键点：**RIP 指向的是「当前指令的末尾」，不是开头**。所以：

```
目标 RVA = 指令所在 RVA + 指令长度(7) + disp32
```

`48 8D` 后面跟一个 `modrm` 字节，再跟 4 字节 `disp32`，所以固定 7 字节：`48 8D [modrm] [disp32]`。判断 `modrm` 是不是 RIP 相对，看低三位是不是 `101`：

```python
if data[i] == 0x48 and data[i+1] == 0x8D and (data[i+2] & 0xC7) == 0x05:
    disp = struct.unpack_from("<i", data, i + 3)[0]      # 有符号！
    target = off_to_rva(i) + 7 + disp
    if target in string_rvas:
        ...                                              # 命中
```

`disp32` 必须按**有符号**读（`<i`），因为它可以是负数。

实测结果：**只有 1 处命中**。

```
step 2 - find code that references it (RIP-relative lea)
  lea at file 0x00d89a29  rva 0x00d8a629
```

验算：`0x00d89a29` 在 `.text` 里，换算 RVA 用 `0xC00`：`0x00d89a29 + 0xC00 = 0x00d8a629` ✓。
这条 `lea` 的机器码是 `48 8d 05 20 aa c7 02`，`disp32 = 0x02c7aa20`：

```
0x00d8a629 + 7 + 0x02c7aa20 = 0x03a05050     ← 正是字符串的 RVA ✓
```

**到这里你已经找到了「打印那句日志」的调用点。** 判断 `suppress` 的代码就在它前面不远处。


## 第 4 步：从 `lea` 往回找那个位测试

编译器把 `suppress = (Flags & 0x80) != 0;` 这种布尔表达式**老老实实展开**成了一串指令。所以往回几十到一百多字节，应该能找到一条「用立即数掩码」的指令。

两种可能的编码都覆盖上：

```python
if data[off] == 0x25:                                   # and eax, imm32
    imm_off, imm = off + 1, struct.unpack_from("<I", data, off + 1)[0]
elif data[off] == 0x81 and (data[off+1] & 0xF8) == 0xE0: # and r/m32, imm32 (/4, mod=11)
    imm_off, imm = off + 2, struct.unpack_from("<I", data, off + 2)[0]
```

!!! tip "为什么用掩码值当筛子"
    我们要找的立即数**恰好等于 `0x80`**（或者补丁后等于 `0x00`），这是个很强的特征 —— 在一个几百字节的窗口里，同时满足「`and` 指令」+「立即数就是 0x80」的候选几乎唯一。**先缩小候选，再人工判读**，比一上来就硬解机器码轻松得多。

实测结果（未打补丁的原始文件）：

```
step 3 - find the flag test before that lea (file 0x00d89a29)
  instruction `and r32, 0x80`
    file offset 0x00d899f3  rva 0x00d8a5f3
    immediate   file offset 0x00d899f4  rva 0x00d8a5f4
    bytes right after the immediate: 85 c0 74 0d  (expect 85 c0 .. = test eax,eax then jz)
  context:
    00d899e4  92 27 ff c6 44 24 75 00 8b 84 24 b8 05 00 00 25
    00d899f4  [80] 00 00 00 85 c0 74 0d c7 84 24 88 00 00 00 01
```

### 手工判读这段机器码

不装反汇编器也能读懂，把这十几条列出来就一目了然（这是本文使用的构建里的实际情况）：

| 文件偏移 | 字节 | 指令 | 说明 |
| --- | --- | --- | --- |
| `0x00d899ec` | `8b 84 24 b8 05 00 00` | `mov eax, [rsp+0x5b8]` | 取出 `Flags` 参数 |
| `0x00d899f3` | `25 80 00 00 00` | `and eax, 0x80` | **← 就是这里**，`suppress = Flags & 0x80` |
| `0x00d899f8` | `85 c0` | `test eax, eax` | 设置标志位 |
| `0x00d899fa` | `74 0d` | `jz +0x0d` → `0x00d89a09` | 结果为 0（没设该标志）→ 跳去写 `0` |
| `0x00d899fc` | `c7 84 24 88 00 00 00 01 00 00 00` | `mov dword [rsp+0x88], 1` | `suppress = true` |
| `0x00d89a07` | `eb 0b` | `jmp +0x0b` → `0x00d89a14` | |
| `0x00d89a09` | `c7 84 24 88 00 00 00 00 00 00 00` | `mov dword [rsp+0x88], 0` | `suppress = false` |
| `0x00d89a14` | `0f b6 84 24 88 00 00 00` | `movzx eax, byte [rsp+0x88]` | 读回来 |
| `0x00d89a1c` | `88 44 24 75` | `mov [rsp+0x75], al` | 存到另一个局部 |
| `0x00d89a20` | `0f b6 44 24 75` | `movzx eax, byte [rsp+0x75]` | 再读 |
| `0x00d89a25` | `85 c0` | `test eax, eax` | |
| `0x00d89a27` | `74 42` | `jz +0x42` → `0x00d89a6b` | **`suppress == 0` 就跳到 Hook 分支** ✓ |
| `0x00d89a29` | `48 8d 05 20 aa c7 02` | `lea rax, [rip+0x2c7aa20]` | 就是刚才那条，指向日志字符串 |

看最后两行：**`jz` 跳向哪里，就直接告诉你哪条路是「不退让」**。这就是为什么不用反汇编器也能确认自己找对了。

!!! warning "卡点"
    - **窗口里找不到 `and ..., 0x80`**：可能是别的编码（例如先 `mov` 到寄存器再 `test`，或者编译器用了 `bt`）。把脚本里的候选打印打开（它会把窗口内所有 `and` 候选列出来），人工看哪个合理。**不要**在没有可靠候选的情况下去改某个碰巧等于 `0x80` 的立即数。
    - **立即数不是 `0x80` 也不是 `0x00`**：说明你手上是另一个构建或另一个分支，此时**必须停下**重新推导，绝不能盲改。
    - **`imm` 后面那 4 个字节不是 `85 c0`（`test eax, eax`）**：你很可能抓到了同窗口里另一个无关的 `and`。这个自检很值得保留。


## 第 5 步：打补丁（先校验，再写）

### 为什么改立即数是最小、最安全的改法

| 方案 | 结果 | 风险 |
| --- | --- | --- |
| **改立即数** `0x80 → 0x00` | `and eax, 0` → 结果恒为 0 → `suppress = false` | **指令长度不变**（还是 5 字节），后续偏移一律不动，改动面最小 ✅ |
| 改 `jz` / `jmp` 的跳转 | 也能让流程走到 Hook 分支 | 要动分支语义，若这段代码被复用或编译器做了尾合并，容易改错 ❌ |
| `nop` 掉整条 `and` | `eax` 会保留上一次的值 | 依赖寄存器状态，语义不确定 ❌ |
| 改源码重编 | 最干净（见下） | 需要 MSVC + Qt 全套环境 |

还有一个细节值得说明：`and eax, 0` 之后紧跟 `test eax, eax`，ZF 必然为 1，于是 `jz +0x0d` 成立 → 跳到 `0x00d89a09` 写入 `0`。**这条链是完全确定性的**，不需要额外考虑其他输入。

!!! tip "更「正确」的修法"
    那个退让分支不回填 `ppImmediateContext`，**本身像是 RenderDoc 的一个 bug** —— 应用请求不被 Hook，不等于 API 契约可以被违反。真正干净的修法是在退让分支里也把该参数透传给真函数（`real(..., ppImmediateContext)`），也就是改源码重编。把它报给上游是最理想的结局；二进制补丁只是在本机达到同样效果的手段。

### 操作流程：备份 → 校验 → 写 → 回读验证

四件事缺一不可：

1. **备份**（`renderdoc.dll.rea-backup`），并检查是否已存在，避免覆盖掉真正的原始文件
2. **写前校验**：确认此处**确实是** `0x80`。这是防「打在错误版本上」的关键闸门
3. **写入**单个字节
4. **回读验证**：文件大小不变、**恰好有 1 个字节不同**、哈希可复现

实测输出（在一份未打补丁的副本上执行 `--apply`）：

```
patching file offset 0x00d899f4: 0x80 -> 0x00
verify  : size 77473792 -> 77473792 (must be equal)
verify  : 1 differing byte(s): ['0xd899f4']
verify  : sha256 9945e05cc587e17c8e34ef7cb5f328a87699d10c3482f861c86915af1ba0358a
```

!!! success "一个能自证的巧合"
    上面这个「副本打完补丁后的 SHA-256」是 `9945e05c...`，而我**真正**在用的那个 `renderdoc.dll` 的 SHA-256 也是 `9945e05c...`。

    这就独立证明了：真实 DLL 与我拿到的原始构建之间，**只差这一个字节**，没有别的改动混在里面。（原始构建是 `00186c7e...`。）

### 关键代码

```python
MASK = 0x80
MASK_PATCHED = 0x00

before = open(dll_path, "rb").read()

# 1) 定位（见前面各步），拿到要改的那个字节的文件偏移 imm_off 和当前值 imm
assert imm in (MASK, MASK_PATCHED), "unexpected immediate - refusing to patch"
if imm == MASK_PATCHED:
    print("already patched"); raise SystemExit(0)

# 2) 备份（不覆盖已有备份）
if not os.path.exists(backup):
    shutil.copy2(dll_path, backup)

# 3) 只改一个字节
data = bytearray(before)
data[imm_off] = MASK_PATCHED
open(dll_path, "wb").write(bytes(data))

# 4) 回读验证
after = open(dll_path, "rb").read()
assert len(before) == len(after)
diffs = [i for i in range(len(after)) if before[i] != after[i]]
assert diffs == [imm_off], "more than one byte changed!"
```


## 第 6 步：验证行为（这一步才算真的成了）

补丁本身只是纸面改动，**必须回到工具里验证**。用 `renderdoccmd capture` 启动目标，然后到**目标进程的 TEMP** 里找日志：

| 检查项 | 打补丁前 | 打补丁后 |
| --- | --- | --- |
| 关键日志 | `Application requested not to be hooked.` | `succeeded and hooking.` |
| D3D11 设备 | 未包装 | `New D3D11 device created: nVidia / RTX 4060 Ti` |
| 设备包装 | 无 | `created wrapped device.` |
| 游戏进程 | 设备创建后约 4 秒退出 | 存活 |
| 截帧 | 不可能 | `Written to disk: ...\ice_frame23006.rdc` |

补丁后的完整证据链：

```
d3d11_hooks.cpp(167) - Debug - succeeded and hooking.
d3d11_device.cpp(163) - Log  - New D3D11 device created: nVidia / NVIDIA GeForce RTX 4060 Ti
d3d11_hooks.cpp(181) - Debug - created wrapped device.
d3d11_device.cpp(2361) - Log - Captured D3D11 frame with 44.2 MB capture section in 0.071s
core.cpp(2225) - Log         - Written to disk: ...\captures\ice_frame23006.rdc
```


## 回滚

```
python patch-renderdoc.py --restore
```

它把 `renderdoc.dll.rea-backup` 覆盖回去，并打印恢复后的 SHA-256（应当回到 `00186c7e...`）。实测这一步也验过：恢复后 `--check` 重新报 `0x80`。


## 完整脚本

把下面这段存成 `patch-renderdoc.py`（只用标准库，**任何 Python 3 都能跑**）。

!!! note "没有 Python 怎么办"
    用 RenderDoc 自带的解释器也能跑：`qrenderdoc.exe --python patch-renderdoc.py`。
    但注意 `qrenderdoc.exe` 是 **GUI 子系统程序，没有可用的 stdout** —— `print` 的内容会消失。这种情况下要把输出写进文件，而且脚本末尾要 `os._exit(0)`，否则它会继续弹主界面。

??? example "patch-renderdoc.py（点击展开）"

    ```python
    #!/usr/bin/env python3
    """Remove RenderDoc's D3D11 opt-out handling from renderdoc.dll.

    --check   locate and describe the patch site (read-only)
    --apply   back up, patch one byte, verify
    --restore restore the .rea-backup over the DLL
    """

    import argparse
    import hashlib
    import os
    import shutil
    import struct
    import sys

    DEFAULT_DLL = r"E:\renderdoc-1.x\renderdoc-1.x\x64\Development\renderdoc.dll"
    LOG_STRING = b"Application requested not to be hooked."
    MASK = 0x80            # D3D11_CREATE_DEVICE_PREVENT_ALTERING_LAYER_SETTINGS_FROM_REGISTRY
    MASK_PATCHED = 0x00
    SEARCH_BACK = 192      # how far before the LEA to look for the flag test


    def sha256(path):
        digest = hashlib.sha256()
        with open(path, "rb") as handle:
            while True:
                chunk = handle.read(1 << 20)
                if not chunk:
                    break
                digest.update(chunk)
        return digest.hexdigest()


    # --------------------------------------------------------------------- PE


    def parse_pe(data):
        if data[:2] != b"MZ":
            raise SystemExit("not an MZ image")
        e_lfanew = struct.unpack_from("<I", data, 0x3C)[0]
        if data[e_lfanew:e_lfanew + 4] != b"PE\0\0":
            raise SystemExit("no PE signature at e_lfanew")
        file_header = e_lfanew + 4
        num_sections = struct.unpack_from("<H", data, file_header + 2)[0]
        size_optional = struct.unpack_from("<H", data, file_header + 16)[0]
        optional = file_header + 20
        magic = struct.unpack_from("<H", data, optional)[0]
        section_table = optional + size_optional
        sections = []
        for index in range(num_sections):
            off = section_table + index * 40
            name = data[off:off + 8].rstrip(b"\0").decode("ascii", "replace")
            vsize, rva, rawsize, raw = struct.unpack_from("<IIII", data, off + 8)
            sections.append({"name": name, "rva": rva, "vsize": vsize,
                             "raw": raw, "rawsize": rawsize})
        return magic == 0x20B, sections


    def off_to_rva(sections, offset):
        for section in sections:
            if section["raw"] <= offset < section["raw"] + section["rawsize"]:
                return section["rva"] + (offset - section["raw"])
        return None


    def hexdump(data, offset, count=32, mark=None):
        start = max(0, offset - (count // 2))
        rows = []
        for row in range(start, start + count, 16):
            cells = []
            for index, byte in enumerate(data[row:row + 16]):
                text = "%02x" % byte
                if mark is not None and row + index == mark:
                    text = "[%s]" % text
                cells.append(text)
            rows.append("    %08x  %s" % (row, " ".join(cells)))
        return "\n".join(rows)


    # ---------------------------------------------------------- locate the site


    def find_log_string(data):
        offsets, start = [], 0
        while True:
            hit = data.find(LOG_STRING, start)
            if hit < 0:
                break
            offsets.append(hit)
            start = hit + 1
        return offsets


    def find_lea_xrefs(data, sections, target_rvas):
        text = next((s for s in sections if s["name"] == ".text"), None)
        if text is None:
            raise SystemExit("no .text section")
        found = []
        for offset in range(text["raw"], text["raw"] + text["rawsize"] - 7):
            if data[offset] == 0x48 and data[offset + 1] == 0x8D and (data[offset + 2] & 0xC7) == 0x05:
                disp = struct.unpack_from("<i", data, offset + 3)[0]
                here = off_to_rva(sections, offset)
                if here is not None and here + 7 + disp in target_rvas:
                    found.append(offset)
        return found


    def find_mask_site(data, lea_offset):
        candidates = []
        for offset in range(max(0, lea_offset - SEARCH_BACK), lea_offset - 4):
            if data[offset] == 0x25:
                candidates.append((offset, offset + 1,
                                   struct.unpack_from("<I", data, offset + 1)[0]))
            elif data[offset] == 0x81 and (data[offset + 1] & 0xF8) == 0xE0:
                candidates.append((offset, offset + 2,
                                   struct.unpack_from("<I", data, offset + 2)[0]))
        return [c for c in candidates if c[2] in (MASK, MASK_PATCHED)], candidates


    def describe(data, dll_path):
        print("file    : %s" % dll_path)
        print("size    : %d bytes" % len(data))
        print("sha256  : %s" % sha256(dll_path))
        is_plus, sections = parse_pe(data)
        print("format  : PE32%s" % ("+" if is_plus else ""))
        for section in sections:
            if section["name"] in (".text", ".rdata"):
                print("  %-8s rva=0x%08x vsize=0x%08x raw=0x%08x size=0x%08x"
                      % (section["name"], section["rva"], section["vsize"],
                         section["raw"], section["rawsize"]))

        print("\nstep 1 - locate the log string")
        string_offsets = find_log_string(data)
        if not string_offsets:
            raise SystemExit("log string not found - wrong DLL or different build")
        targets = set()
        for offset in string_offsets:
            rva = off_to_rva(sections, offset)
            targets.add(rva)
            print("  '%s'" % LOG_STRING.decode())
            print("    file offset 0x%08x  ->  rva 0x%08x" % (offset, rva))

        print("\nstep 2 - find code that references it (RIP-relative lea)")
        xrefs = find_lea_xrefs(data, sections, targets)
        if not xrefs:
            raise SystemExit("no lea references the string")
        for offset in xrefs:
            print("  lea at file 0x%08x  rva 0x%08x" % (offset, off_to_rva(sections, offset)))
        if len(xrefs) != 1:
            print("  WARNING: %d references; verify each candidate" % len(xrefs))

        results = []
        for lea_offset in xrefs:
            print("\nstep 3 - find the flag test before that lea (file 0x%08x)" % lea_offset)
            interesting, all_candidates = find_mask_site(data, lea_offset)
            if not interesting:
                print("  no candidate in the preceding %d bytes" % SEARCH_BACK)
                print("  and-candidates seen: %s" % [(hex(o), hex(v)) for o, _, v in all_candidates[-4:]])
                continue
            offset, imm_off, imm = interesting[-1]
            following = data[imm_off + 4:imm_off + 8]
            print("  instruction `and r32, 0x%02x`" % imm)
            print("    file offset 0x%08x  rva 0x%08x" % (offset, off_to_rva(sections, offset)))
            print("    immediate   file offset 0x%08x" % imm_off)
            print("    bytes right after: %s  (expect 85 c0 .. = test eax,eax then jz)"
                  % " ".join("%02x" % b for b in following))
            print("  context:")
            print(hexdump(data, imm_off, 32, mark=imm_off))
            results.append((offset, imm_off, imm))

        return results


    # ------------------------------------------------------------------ actions


    def do_check(dll_path):
        results = describe(open(dll_path, "rb").read(), dll_path)
        print()
        if not results:
            print("RESULT: no patch site resolved")
            return 1
        for _, _, imm in results:
            if imm == MASK:
                print("RESULT: patchable - currently 0x%02x, --apply would write 0x00" % imm)
            elif imm == MASK_PATCHED:
                print("RESULT: already patched (immediate is 0x00)")
            else:
                print("RESULT: unexpected immediate 0x%02x - do NOT patch blindly" % imm)
        return 0


    def apply_patch(dll_path):
        backup = dll_path + ".rea-backup"
        before = open(dll_path, "rb").read()
        results = describe(before, dll_path)
        print()
        if not results:
            print("nothing to patch")
            return 1
        offset, imm_off, imm = results[-1]
        if imm == MASK_PATCHED:
            print("already patched; nothing to do")
            return 0
        if imm != MASK:
            print("immediate is 0x%02x, expected 0x%02x - refusing" % (imm, MASK))
            return 2

        if not os.path.exists(backup):
            shutil.copy2(dll_path, backup)
            print("backup written: %s" % backup)
        else:
            print("backup already exists (kept): %s" % backup)

        print("patching file offset 0x%08x: 0x%02x -> 0x%02x" % (imm_off, imm, MASK_PATCHED))
        data = bytearray(before)
        data[imm_off] = MASK_PATCHED
        with open(dll_path, "wb") as handle:
            handle.write(bytes(data))

        after = open(dll_path, "rb").read()
        diffs = [i for i in range(len(after)) if before[i] != after[i]]
        print("verify  : size %d -> %d" % (len(before), len(after)))
        print("verify  : %d differing byte(s): %s" % (len(diffs), [hex(i) for i in diffs[:5]]))
        print("verify  : sha256 %s" % sha256(dll_path))
        print("\nnow launch the target through renderdoccmd and look for")
        print("  'succeeded and hooking.' and 'New D3D11 device created' in the target-side log.")
        return 0


    def do_restore(dll_path):
        backup = dll_path + ".rea-backup"
        if not os.path.exists(backup):
            print("no backup at %s" % backup)
            return 1
        shutil.copy2(backup, dll_path)
        print("restored %s from %s" % (dll_path, backup))
        print("sha256  : %s" % sha256(dll_path))
        return 0


    def main():
        parser = argparse.ArgumentParser(description=__doc__,
                                         formatter_class=argparse.RawDescriptionHelpFormatter)
        group = parser.add_mutually_exclusive_group(required=True)
        group.add_argument("--check", action="store_true")
        group.add_argument("--apply", action="store_true")
        group.add_argument("--restore", action="store_true")
        parser.add_argument("--dll", default=DEFAULT_DLL)
        args = parser.parse_args()

        if not os.path.exists(args.dll):
            raise SystemExit("not found: %s" % args.dll)
        if args.check:
            return do_check(args.dll)
        if args.apply:
            return apply_patch(args.dll)
        return do_restore(args.dll)


    if __name__ == "__main__":
        sys.exit(main())
    ```


## 常见卡点清单

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 写文件报「另一个程序正在使用」 | `qrenderdoc` / `renderdoccmd` / 被抓帧的目标还占着这个 DLL | 全部关掉再写 |
| 打完补丁行为没变 | 改的不是**实际被注入的那个** `renderdoc.dll`（机器上可能有多份 RenderDoc） | 确认注入的 DLL 与 `renderdoccmd.exe` 同目录，并比对哈希 |
| `--check` 说 already patched，但游戏仍崩 | 你可能在用一个以前打过补丁的备份 | 用 `--restore` 回到原版再确认一次 |
| 日志字符串找不到 | 版本不同 / 不是这个分支 | 别硬改，先去源码里确认这个版本有没有这段 |
| 截帧热键无反应但日志显示 `hooking` | 目标在独占全屏下热键不灵 | 加 `--opt-disallow-fullscreen`，或改用 target control 程序化触发抓帧 |
| 注入根本不成功（真正的反篡改） | 对方不"配合" | **本文方法无效** —— 这个补丁只改一个判断，前提是工具已经成功注入并注册了 Hook |


## 原理小结：为什么「一个字节」就够

这是整件事最值得记住的部分。

### 1. 图形调试器靠拦「创建函数」拿到对象

D3D11 在 Windows 上就是普通 COM：`d3d11.dll` 导出 `D3D11CreateDevice*`，返回 `ID3D11Device` 接口指针。RenderDoc 的做法是**替换这些导出函数**，在应用创建时：

- 调真正的创建函数拿到真实设备
- 新建一个 `WrappedID3D11Device`，把真实设备包在里面
- 把 wrapper 的指针**冒充**成设备返回给应用

之后应用每一次 `Draw*` / `Map` / `Present` 都打在 wrapper 上，于是状态、资源、命令全都被记录下来。Vulkan 走的是另一套机制（**layer**，在实例/设备创建时由 loader 链入），GL 则拦 `wglGetProcAddress` 之类的入口 —— 但共同点是：**都发生在创建那一刻**。

这直接解释了第一次失败：设备在注入之前就创建完了，创建函数再也不会被调用。

### 2. 一个布尔值承载了整个策略

RenderDoc 里那个 `suppress` 就是**总开关**：真 → 完全不介入；假 → 包装并接管。所以只要把它钉成「假」，整个工具的行为就翻转过来了。这类「一处条件控制全局」的开关在逆向里非常常见 —— **找到它，比到处打洞有效得多**。

### 3. 工具是**主动配合**这个标志的

这一点也要看清：不是我们绕过了什么防护，而是 RenderDoc **按约定**尊重了应用的请求。这个 opt-out 是规范性的、可预期的行为，所以它出现在日志里、有明确的字符串、有唯一的代码分支 —— 顺着工具自己的痕迹走，就能直达。

**如果对方不配合（真正的反篡改），就没有这种便利了**：不会有日志告诉你「我退出了」，不会有一个语义清晰的分支等你去找，取而代之的是完整性校验、模块扫描、Hook 检测。这两件事要分清。

### 4. 通用教训

- **工具「不工作」时，先读工具自己的日志。** 答案常常就写在里面（这次是两行日志直接给出了结论）。
- **然后读工具自己的源码。**「为什么它会这样」只有源码能回答，而源码读懂了往往就不用反汇编了。
- **用字符串当锚点，比猜机器码可靠得多。** `lea` + RIP 相对寻址的 7 字节模式，是定位「代码引用某数据」的通用手法。
- **写之前一定要校验原字节。** 偏移是构建相关的，校验是唯一的保险。
- **把观测和推断分开写。** 这次「崩溃是因为悬空指针」是推断（有强证据支持），不是观测。


## 这个补丁改了什么、没改什么

!!! danger "边界与风险"
    这个 `0x80` 标志存在的**目的就是防图形调试器**。对**带反作弊的在线游戏**这么做违反用户协议，且存在**封号风险** —— 反作弊可以静默记录、事后处理，你从外部看不到。本文的全部内容只针对**图形管线的学习性分析**，请勿用于任何绕过游戏机制的目的。

**改动了**：`renderdoc.dll` 里的 1 个字节（有备份，一条命令可还原）。

**没有改动游戏**：注入的 DLL 只存在于目标进程内存里，进程退出即消失。实测证据（用 RenderDoc 启动并抓帧之后，扫描游戏目录）：

- 游戏目录里**没有任何 `renderdoc*` 文件**
- 游戏目录里**没有任何 `.rdc`**（抓帧只写到我指定的输出目录）
- 唯一被写的是游戏**自己**的启动文件（`Persistent\ScriptVersion`、`ChannelName`、`DownloadPref` 等）—— 这些在**不用 RenderDoc** 的正常启动里同样会写

**但这个补丁是全局的**：从此以后，任何用它抓帧的目标都不再享受那个 opt-out。要恢复就把备份覆盖回去。

另有一个副作用值得知道：`--opt-disallow-fullscreen` 会让 RenderDoc 把交换链描述里的 `Windowed` 改成 `TRUE`（`d3d11_hooks.cpp` 里那段 `pUsedSwapDesc->Windowed = TRUE;`），游戏有可能把「窗口化」当成你的偏好存下来。如果改用**程序化触发抓帧**（见下），就不需要这个选项了。


## 附：程序化抓帧（比按热键可靠）

`qrenderdoc --python` 里连 target control，直接命令目标抓帧：

```python
import renderdoc as rd

control = rd.CreateTargetControl("", ident, "my-client", False)   # ident 从目标日志里取
print(control.Connected(), control.GetPID())
control.TriggerCapture(1)          # 抓 1 帧
```

!!! note "三个踩坑记录"
    - **`GetAPI()` 不能当判据。** 设备已被成功 Hook 时它照样返回空字符串 —— 我一开始就被它误导了一轮。判断是否 Hook 成功，看日志里的 `succeeded and hooking.` / `New D3D11 device created`。
    - **这套 pybind 存根的属性/方法要看清楚。** 存根里 `def x(self)` 和 `def x(self, value)` 成对出现的是**属性**，只出现一次的是**方法**。我在这上面踩了两次（`ActionDescription.GetName` 需要一个 `SDFile` 参数、`message.type` 是属性）。
    - **`NewCapture` 消息报的是列表里的第一个抓帧，不一定是刚抓的那个。** 更稳的做法是直接盯输出目录，等新文件出现且大小稳定。


## 一句话总结

> 游戏用 `D3D11_CREATE_DEVICE_PREVENT_ALTERING_LAYER_SETTINGS_FROM_REGISTRY`（`0x80`）告诉调试器「别碰我」，RenderDoc 照办了 —— 而它退让的那条分支既不包装设备（截不到帧），也不回填立即上下文（把游戏搞崩）。把 `and eax, 0x80` 改成 `and eax, 0`，**一个字节**同时修好了这两件事。
