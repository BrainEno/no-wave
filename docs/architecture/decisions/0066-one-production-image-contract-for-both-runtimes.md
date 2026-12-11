# ADR 0066: 生产镜像只有一份容器契约，两个运行时共用

- Status: Accepted
- Implementation: Done
- Date: 2026-12-11
- 关联：[ADR 0065](0065-runtime-capability-gate.md)、[ADR 0060](0060-runtime-neutral-launcher-and-staged-bun-migration.md)、[ADR 0029](0029-one-deployment-path.md)

## 上下文

两个生产镜像（`apps/api/Dockerfile`、`apps/web-rr/Dockerfile`）都同时携带 Node.js
和 Bun，由 `RUNTIME` 决定谁真正提供服务（ADR 0060）。镜像因此是**运行时中立**的：
同一份产物，部署时选一个运行时。

但 CI 里的 `container-image` job 此前**不是**中立的。它有两个手写的 shell 块，而这两个
块**测的不是同一件事**：

| | Node 块 | Bun 块 |
| --- | --- | --- |
| 共享 HTTP 契约（`scripts/container-smoke.ts`） | 跑 | **不跑** |
| 冷启动计时 | 跑 | **不跑** |
| stop/start 唤醒周期 | 跑 | **不跑** |
| SIGTERM 退出码检查 | 跑 | **不跑** |
| 镜像自带的 healthcheck 变 healthy | 跑 | 跑（只针对单容器） |
| `/ready`、`/healthz`、首页、404 | 跑 | 跑 |

Bun 块是 Node 块的**真子集**。这不是疏忽，是"先证明 Bun 能起来，再慢慢补齐"留下的
中间状态。问题在于：**没有人比较过这两块**，所以这个差距不会自己变窄，只会在 CI
变绿的同时一直存在。一个 Bun 容器可以在共享契约、唤醒周期和优雅退出这三条上从未被
执行过的情况下上线。

这一轮要解决的正是这个差距，而且它不是学术问题：

- 目标是让**生产镜像**在 Bun 下真正跑起来（用户在本轮明确选定的重点），不是只让
  Bun 能启动一个进程；
- 接下来要部署的形态是**容器平台**（Cloudflare Containers 一类的可缩放到零的宿主）。
  这类宿主的两个收费点恰好就是本契约里两条"CI 便利"性质的检查：**冷启动**和
  **干净停止**。缩到零的宿主会发 SIGTERM，然后在下一个请求上从一块新磁盘起一个
  新实例；能优雅退出、能冷启动，是产品行为，不是 CI 仪式。

## 决策

### 一、契约只有一份，运行时是唯一的变量

新增 `scripts/container-image-smoke.ts`。它是**唯一**的容器契约，Node 趟和 Bun 趟
都调用它，差别只有 `CONTAINER_SMOKE_RUNTIME` 一个环境变量。

工作流里不再有任何手写的容器命令：`container-image` job 现在只做两件事——

```yaml
- name: Meet the whole contract under Node
  env: { CONTAINER_SMOKE_RUNTIME: node, ... }
  run: node scripts/container-image-smoke.ts
- name: Meet the whole contract under Bun
  env: { CONTAINER_SMOKE_RUNTIME: bun, ... }
  run: node scripts/container-image-smoke.ts
```

`scripts/container-image-ci.test.ts` 现在**断言工作流里一条 `docker run` 都没有**。
工作流自己起容器，就意味着有一个容器是契约不知道的容器。

### 二、契约是**一个计划**，不是一个副作用

Docker 不是哪台机器上都有的，所以契约被拆成两层：

1. **计划**（纯值）：`contractPlan(runtime, options)` 返回一个 `ContractStep[]`。
   计划里有"检查镜像元数据"、"用被测运行时迁移"、"启动某个角色"、"跑共享 HTTP
   契约"、"等健康检查"、"唤醒"、"干净停止"、"拆除"这些步骤。计划**不含任何副作用**。
2. **执行**：同一个文件里的执行器按计划调用 Docker。

这样切分不是为了好看。契约的**对称性**必须在 Docker 存在之前就能被检查，而检查
一份 shell 文本是做不到的——shell 里"少测一步"和"多测一步"在文本层面无法区分。

### 三、对称性由测试保证，不由纪律保证

新增 `scripts/container-image-smoke.test.ts`。它断言：

- 两个运行时的计划**步骤种类与顺序完全相同**（不是包含关系）；
- 被测运行时到达**每一个**容器：迁移用它、每个角色用它；
- 共享 HTTP 契约跑**两次**：启动之后一次、唤醒之后一次；
- 每个角色自己的 Docker healthcheck 都必须到 `healthy`；
- 每个角色都在 SIGTERM 下以 0 退出；
- 契约会问每个服务角色"**你跑在哪个运行时上**"，并且期望值就是被测的那个。

最后一条是从旧 Bun 块继承下来、但之前只在 Bun 块里存在的一条**关键**检查：`RUNTIME=bun`
是对镜像入口的**请求**，而一个悄悄退回 Node 的入口会服务完整个契约并且看起来完全
健康。角色在**自己的启动日志**里报出运行时，这条契约现在对两个运行时都要求。

镜像层面的不变量（迁移先于启动、迁移与两个数据库角色共用同一个卷和同一个库文件、
API 的 readiness 所需的三件密钥、worker 是 API 镜像里跑起来的独立容器而不是一次
性的假 drain、一次性迁移容器用完即删）现在也由 `scripts/container-image-ci.test.ts`
断言，但断言的**对象**从"工作流里的 shell 文本"换成了**契约的计划和它生成的
Docker 参数**——`containerRunArgs()` 是一个纯函数，返回参数数组，于是这些不变量
不需要 Docker 也能被检查。

### 四、冷启动和干净停止是契约的一部分

- 冷启动从 **Web 容器**起算（它是最后起来的那一个，也就是用户真正等待的那一个），
  上限 60 秒；超了就是失败，不是警告。
- 唤醒周期会 `stop` 再 `start` 角色，并且**在停止之后、启动之前**检查退出码——
  容器一旦重新启动，退出码就不再有意义了。

### 五、失败路径也要拆除

契约的拆除在 `finally` 里执行，失败时同样执行。留下的容器会让**下一趟**因为名字
冲突而失败，而那看起来像是契约失败，真实原因会被吃掉。工作流末尾的
`Stop the containers` 步骤保留，作为"运行器被取消"这一种情况的兜底。

## 后果

- **Bun 那一半不再是子集。** 两个运行时现在被同一份契约、同一个计划、同一个期望值
  约束，而且这份相等性是**被测试断言的**。以后想给 Bun 少测一步，先要改测试。
- **`container-image` 仍然是 required check**，但它现在守的是"生产镜像在两个运行时
  下都满足完整契约"，而不是"生产镜像在 Node 下满足完整契约、Bun 下能起来"。
- **CI 的主门禁仍然在 Node 上。** 本轮刻意**不**把整个 CI 翻转成 Bun：那是一个
  更大的、独立的一次决策，而本轮的重点是镜像与容器运行本身。把镜像门禁收紧，同
  时不假装整个仓库已经可以只靠 Bun 守住，是两个可以分开完成的事情。
- **契约变成了一份部署产物。** 同一个脚本可以在本地、在 CI、在部署前的检查里跑。
  它的每一条断言都对应着"容器宿主会怎么对待这个进程"：SIGTERM、缩容到零、新磁盘
  上的新实例、端口只监听 `0.0.0.0`、Web 通过 `API_BASE_URL` 找 API 而不是通过
  localhost。
- **执行仍然需要 Docker。** 纯计划测试覆盖的是契约的**形状**；真实容器行为由 CI
  里的 `container-image` job 执行。本仓库的开发沙箱没有 Docker，因此本地无法证明
  容器真的起来了——这件事只能由 CI 证明，这一点在验收证据里必须写清楚。

## 证据

- `scripts/container-image-smoke.test.ts`：计划对称性、运行时到达每个容器、两次共享
  HTTP 契约、健康检查、唤醒周期、干净停止、运行时身份。
- `scripts/container-image-ci.test.ts`：迁移顺序与共享卷、readiness 密钥、一次性迁移
  容器、worker 的独立性、镜像元数据，以及"工作流自己不起容器、两次契约调用带同样
  的密钥"。
- `.github/workflows/ci.yml` 的 `container-image` job：两次 `node scripts/container-image-smoke.ts`。
