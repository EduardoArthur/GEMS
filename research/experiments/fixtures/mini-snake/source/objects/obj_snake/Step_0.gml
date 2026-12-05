/// Move one cell per tick and turn with the arrow keys.
if (keyboard_check_pressed(vk_right)) { dir_x = 1; dir_y = 0; }
if (keyboard_check_pressed(vk_left)) { dir_x = -1; dir_y = 0; }
if (keyboard_check_pressed(vk_up)) { dir_x = 0; dir_y = -1; }
if (keyboard_check_pressed(vk_down)) { dir_x = 0; dir_y = 1; }

tick += 1;
if (tick >= move_every) {
    tick = 0;
    x += dir_x * cell;
    y += dir_y * cell;
}
