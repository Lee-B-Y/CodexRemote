# 安卓问答与桌面项目一致性

用户已批准上一轮提出的历史问答卡片、手机回答、双端同步方案，并要求首页采用桌面项目与最近语义，隐藏Guardian review。本轮直接实施并覆盖安装S25。

1. 从当前 CODEX_HOME/.codex-global-state.json 只读读取 local-projects、project-order、thread-project-assignments、projectless-thread-ids。项目显示真实名称及排序，按显式归属分类；不把每个cwd变成项目，不更改桌面状态文件。最近按时间显示所有普通主会话，包括有项目和无项目会话。
2. Guardian review按结构化来源/角色和明确名称识别，在首页、会话子代理栏隐藏；不删除数据，不屏蔽真正审批，也不误藏一般reviewer协作agent。
3. 历史send_user_message_question_reply只按已验证格式解析为问题/回答卡片，不把内容当HTML，异常格式保留原文。保留消息其他正文、附件及持久缓存字段。
4. 手机表单支持异步agentMessage.questions及原生item/tool/requestUserInput。使用稳定问题ID、选项与自由填写；提交前核对当前owner、请求仍待答和问题ID，桌面已回答或已过期则禁止再次投递。电脑/手机回答、重连均刷新权威状态。未知结果不自动重发。
5. 桌面任务回传原owner：原生用thread-follower-submit-user-input；异步用桌面已有的问答回复消息封装。辅助AppServer只回答它自己持有的原生请求。禁止回退双启动。令牌及现有持久去重保护沿用。
6. 不改变公网拓扑、其他业务或用户工作聊天；只在既有独立测试会话验收。保留原APK、签名及切换前配置/账本快照，发布0.3.8-lee.3/versionCode1203；不能将实现阶段已重建的dist描述为旧版二进制备份。

## 消息接口

DesktopProject = {id:string,name:string,rootPaths:string[],threadIds:string[]}
UserInputOption = {label:string,description?:string}
UserInputQuestion = {id:string,title:string,header?:string,options:UserInputOption[],allowFreeform:boolean,isSecret?:boolean,multiSelect?:boolean}
UserInputRequest = {id:string,threadId:string,turnId:string,kind:'async'|'tool',questions:UserInputQuestion[]}

Client: projects.list；user-input.list {threadId}；user-input.answer {requestId,threadId,inputId,answers:Record<string,string[]>,clientUserMessageId:string}。
Server: projects.snapshot {projects,available:boolean}；user-input.snapshot {threadId,requests:UserInputRequest[]}；user-input.submitted {requestId,threadId,inputId}；错误沿用error。快照是权威替换，空数组消除已处理/过期表单，连接中断后须新快照才可答题。

## 验证

覆盖真实项目与孤立cwd、显式无项目、Windows路径、普通reviewer保留、Guardian隐藏；历史问答安全解析/缓存；原生和异步问答验证/回传/过期/重复/重连；React表单/窄屏布局；完整测试及构建。真实测试会话中请求问题、从移动协议回答、确认agent收到答案并继续；ADB安装保留配对，手机实机检查列表和表单。不能真实验证的场景如实记录。
