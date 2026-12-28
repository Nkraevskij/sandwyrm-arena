import bpy
import os
import json

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=r'd:\dune\assets\rider-animated.fbx')

# Find mesh and armature
arm = next((o for o in bpy.data.objects if o.type == 'ARMATURE'), None)
mesh = next((o for o in bpy.data.objects if o.type == 'MESH'), None)

if not arm or not mesh:
    raise RuntimeError('Missing Armature or Mesh in rider-animated.fbx')

# Ensure Armature is active and mesh is decimated cleanly while preserving skin weights & UVs
bpy.context.view_layer.objects.active = mesh
mesh.select_set(True)

# Decimate from 50k polys to ~14k tris while preserving vertex weights and UVs
if len(mesh.data.polygons) > 16000:
    dec = mesh.modifiers.new(name='Decimate', type='DECIMATE')
    dec.ratio = 14000.0 / max(1, len(mesh.data.polygons))
    dec.use_collapse_triangulate = True
    # Move Decimate above Armature modifier so skinning stays intact
    bpy.ops.object.modifier_move_to_index(modifier=dec.name, index=0)
    bpy.ops.object.modifier_apply(modifier=dec.name)

# Resize any packed/loaded textures > 1024 down to 1024 max
for img in bpy.data.images:
    w, h = img.size
    if w > 1024 or h > 1024:
        scale = 1024.0 / max(w, h)
        img.scale(max(1, int(round(w * scale))), max(1, int(round(h * scale))))
        img.pack()

# Rename action cleanly to SkateboardingIdle
if bpy.data.actions:
    bpy.data.actions[0].name = 'SkateboardingIdle'

# Make sure NLA / active action is set for glTF export
if arm.animation_data and arm.animation_data.action:
    arm.animation_data.action.name = 'SkateboardingIdle'

out_path = r'd:\dune\assets\models\rider_animated.glb'
bpy.ops.export_scene.gltf(
    filepath=out_path,
    export_format='GLB',
    export_yup=True,
    export_animations=True,
    export_skins=True,
    export_texcoords=True,
    export_normals=True,
    export_materials='EXPORT',
    export_image_format='WEBP',
    export_image_quality=82,
    export_optimize_animation_size=True,
)

size_bytes = os.path.getsize(out_path)
print('EXPORT_OK:' + json.dumps({
    'path': out_path,
    'bytes': size_bytes,
    'mb': round(size_bytes / (1024 * 1024), 3),
    'verts': len(mesh.data.vertices),
    'polys': len(mesh.data.polygons),
    'images': [(i.name, list(i.size)) for i in bpy.data.images],
    'actions': [a.name for a in bpy.data.actions],
}))
