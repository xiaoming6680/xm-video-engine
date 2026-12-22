# 接节点的小工具，材质、环境光、合成器的节点树都能用：建节点、接一段、做算式。


def add_node(tree, kind, **kw):
    """新建节点。kw 里是插槽名的设默认值，别的当节点属性设。"""
    n = tree.nodes.new(kind)
    for k, v in kw.items():
        if k in n.inputs:
            n.inputs[k].default_value = v
        else:
            setattr(n, k, v)
    return n


def through(tree, src, kind, slot='Image', **kw):
    """src 接进一个新节点的 slot，返回它的第一个输出。"""
    n = add_node(tree, kind, **kw)
    tree.links.new(src, n.inputs[slot])
    return n.outputs[0]


def mix(tree, factor, a, b):
    """a、b 按 factor 混（线性）。a、b 是插槽或颜色。"""
    n = add_node(tree, 'ShaderNodeMix', data_type='RGBA', clamp_factor=True)
    tree.links.new(factor, n.inputs['Factor'])
    for slot, v in (('A', a), ('B', b)):
        s = next(x for x in n.inputs if x.name == slot and x.type == 'RGBA')
        if hasattr(v, 'links'):
            tree.links.new(v, s)
        else:
            s.default_value = v
    return next(x for x in n.outputs if x.type == 'RGBA')


def calc(tree, op, a, b=None, clamp=False):
    """一步算式（ShaderNodeMath）。a、b 是插槽或数。"""
    n = add_node(tree, 'ShaderNodeMath', operation=op, use_clamp=clamp)
    for s, v in zip(n.inputs, (a, b)):
        if hasattr(v, 'links'):
            tree.links.new(v, s)
        elif v is not None:
            s.default_value = v
    return n.outputs[0]


def vec(tree, op, a, b):
    """一步向量算式：SCALE 的 b 是一个数的插槽，别的 b 是向量插槽。"""
    n = add_node(tree, 'ShaderNodeVectorMath', operation=op)
    tree.links.new(a, n.inputs[0])
    tree.links.new(b, n.inputs['Scale' if op == 'SCALE' else 1])
    return n.outputs[0]
