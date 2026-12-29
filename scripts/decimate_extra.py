import bpy, sys

def decimate_glb(path, target_tris):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    total = sum(len(o.data.polygons) for o in meshes)
    ratio = min(1.0, max(0.03, target_tris / max(1, total)))
    for o in meshes:
        bpy.context.view_layer.objects.active = o
        mod = o.modifiers.new(name='Dec', type='DECIMATE')
        mod.ratio = ratio
        bpy.ops.object.modifier_apply(modifier=mod.name)
    after = sum(len(o.data.polygons) for o in meshes)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_image_format='WEBP', export_draco_mesh_compression_enable=False)
    print(f"DECIMATED {path}: {total} -> {after} tris")

decimate_glb('d:/dune/assets/models/rider.glb', 750)
decimate_glb('d:/dune/assets/models/worm_head.glb', 1350)
decimate_glb('d:/dune/assets/models/worm_head_lod.glb', 820)
