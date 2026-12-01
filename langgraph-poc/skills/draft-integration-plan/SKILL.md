---
name: draft-integration-plan
description: 在编写 OSC API 对接方案时，先确认技术栈与希望验证的能力，再按用户的选择给出实施步骤。
---

# OSC API 对接方案

1. 如果用户还未提供技术栈和关注点，用 `ask_user` 在一个 Questions 表单中收集两项信息：技术栈用单选（TypeScript、Python，并允许自定义），关注点用多选（结构化表单、暂停与恢复）。
2. 等用户回答后，用所选技术栈给出三步对接方案：准备配置、验证一条链路、记录验证结果。
